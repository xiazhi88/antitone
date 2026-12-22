"""Offline contract tests: fixtures are never loaded by the normal service."""
from __future__ import annotations

import contextlib
import json
import socket
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener, ProxyHandler

from yushang_access import yushang_key_action
from yushang_collector import YushangSource, _yushang_fetch, yushang_collect, yushang_init_db, yushang_load_config
from yushang_packs import YushangPackError, _YushangPinnedHTTPS, yushang_fetch_pack, yushang_pack_source
from yushang_rss import YushangFeedError, yushang_parse_feed


_YUSHANG_SCRIPT = Path(__file__).with_name("yushang_collector.py")
_YUSHANG_OLD = "Fri, 11 Dec 2026 07:00:00 +0800"
_YUSHANG_NEW = "Fri, 11 Dec 2026 08:00:00 +0800"


def _yushang_item(yushang_link, yushang_title, yushang_date):
    return (f"<item><title>{yushang_title}</title><link>{yushang_link}</link>"
            f"<pubDate>{yushang_date}</pubDate><description><![CDATA[<p>原版正文清洗</p>]]></description></item>")


def _yushang_rss(*yushang_items):
    return ("<rss version='2.0'><channel><title>RSS 验收</title>" + "".join(yushang_items) + "</channel></rss>").encode()


def _yushang_wait(yushang_operation, yushang_description):
    yushang_deadline = time.monotonic() + 7
    while time.monotonic() < yushang_deadline:
        yushang_result = yushang_operation()
        if yushang_result:
            return yushang_result
        time.sleep(0.04)
    raise AssertionError(yushang_description)


class YushangPackFetchTests(unittest.TestCase):
    @staticmethod
    def _yushang_dns(yushang_addr):
        return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (yushang_addr, 443))]

    @staticmethod
    def _yushang_http(yushang_code, yushang_headers=(), yushang_body=b""):
        yushang_reply = MagicMock()
        yushang_reply.status = yushang_code
        yushang_reply.getheaders.return_value = list(yushang_headers)
        yushang_reply.read1.side_effect = [yushang_body, b""] if yushang_body else [b""]
        yushang_conn = MagicMock()
        yushang_conn.getresponse.return_value.__enter__.return_value = yushang_reply
        return yushang_conn

    def test_pack_urls_reject_private_ambiguous_insecure_and_credential_urls_without_dns(self):
        with patch("yushang_packs.socket.getaddrinfo", side_effect=AssertionError("validation resolved DNS")):
            for yushang_host in ("localhost", "blog.localhost", "localhost.localdomain", "router.local", "service.internal",
                                 "127.1", "2130706433", "0177.0.0.1", "0x7f.0.0.0x1", "127.0.0.1", "10.1.2.3",
                                 "172.16.1.1", "192.168.0.1", "169.254.169.254", "100.64.1.1", "198.18.0.1",
                                 "192.0.2.1", "224.0.0.1", "0.0.0.0", "[::1]", "[fc00::1]", "[ff02::1]",
                                 "[fe80::1]", "[::ffff:127.0.0.1]", "[64:ff9b::7f00:1]", "[2002:7f00:1::]",
                                 "[2001:db8::1]", "[3fff::1]", "[fe80::1%25lo0]", "127%2e0%2e0%2e1",
                                 "example.org:", "example.org:80", "example.org:8443", "[2606:4700::1111]junk",
                                 "user:password@example.org", "example.org..", "example.invalid", "a.onion"):
                with self.subTest(yushang_host=yushang_host), self.assertRaises(YushangPackError):
                    yushang_pack_source({"name": "Example", "category": "财经", "url": "https://" + yushang_host + "/feed"})
            for yushang_url in ("http://example.org/feed", "file:///feed", "https://example.org/feed#x",
                                 "https://example.org/feed?TOKEN=secret", "https://example.org/feed?%74oken=secret",
                                 "https://example.org/feed?sc_lang=en", "https://hkex.com.hk.evil.org/feed?sc_lang=en",
                                 "https://hkex.com.hk/feed?sc_lang=en%26token%3Dsecret",
                                 "https://hkex.com.hk/feed?sc_lang=en&sc_lang=en", "https://hkex.com.hk/feed?sc_lang=en;token=x",
                                 "https://hkex.com.hk/feed?sc_lang=en&key=x", "https://example.org/\tfeed",
                                 "https://example.org/\\feed", "https://example.org/%xy", "https://example.org/?"):
                with self.subTest(yushang_url=yushang_url), self.assertRaises(YushangPackError):
                    yushang_pack_source({"name": "Example", "category": "财经", "url": yushang_url})
            for yushang_url in ("https://example.org/feed", "https://example.org:443/feed", "https://8.8.8.8/feed",
                                "https://[2606:4700::1111]/feed", "https://www.hkex.com.hk/feed?sc_lang=en"):
                self.assertEqual(yushang_pack_source({"name": "Example", "category": "财经", "url": yushang_url})["url"],
                                 yushang_url)

    def test_packed_feed_never_dials_private_or_mixed_dns_and_uses_no_proxy(self):
        yushang_valid = self._yushang_dns("8.8.8.8")
        yushang_private = self._yushang_dns("127.0.0.1")
        yushang_mapped = [(socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("::ffff:127.0.0.1", 443, 0, 0))]
        for yushang_records in ([], yushang_private, yushang_valid + yushang_private, yushang_valid + yushang_mapped):
            with self.subTest(yushang_records=yushang_records), \
                    patch("yushang_packs.socket.getaddrinfo", return_value=yushang_records), \
                    patch("yushang_packs.socket.socket") as yushang_socket:
                with self.assertRaises(YushangPackError):
                    yushang_fetch_pack("https://public.example.org/feed", 256, {})
                yushang_socket.assert_not_called()
        yushang_packed = YushangSource("Packed", "https://public.example.org/feed", None, "", 300, yushang_pack_source=True)
        with patch("yushang_collector.yushang_fetch_pack", return_value=(b"rss", "https://public.example.org/final")) as yushang_fetch, \
                patch("yushang_collector.build_opener") as yushang_opener:
            self.assertEqual(_yushang_fetch(yushang_packed), (b"rss", "https://public.example.org/final"))
            self.assertEqual(yushang_fetch.call_args.args[:2], (yushang_packed.yushang_url, 4 * 1024 * 1024))
            yushang_opener.assert_not_called()

    def test_tls_connect_pins_numeric_address_but_preserves_dns_name_for_sni_and_host(self):
        yushang_context = MagicMock()
        yushang_socket = MagicMock()
        yushang_tls = yushang_context.wrap_socket.return_value
        yushang_conn = _YushangPinnedHTTPS("news.example.org", [(socket.AF_INET, ("8.8.8.8", 443))],
                                            yushang_context, time.monotonic() + 12)
        with patch("yushang_packs.socket.socket", return_value=yushang_socket), \
                patch("yushang_packs.socket.getaddrinfo", side_effect=AssertionError("unexpected second resolution")):
            yushang_conn.request("GET", "/feed")
            yushang_socket.connect.assert_called_once_with(("8.8.8.8", 443))
            yushang_context.wrap_socket.assert_called_once_with(yushang_socket, server_hostname="news.example.org")
            self.assertIn(b"Host: news.example.org\r\n", yushang_tls.sendall.call_args.args[0])
            yushang_conn.close()
            yushang_tls.close.assert_called_once()

    def test_packed_redirect_validates_destination_each_hop_and_drops_private_and_plaintext_targets(self):
        for yushang_location, yushang_dns_next in (
            ("https://127.0.0.1/feed", []), ("http://public.example.org/feed", []),
            ("https://public.example.org:8443/feed", []), ("https://public.example.org/feed?token=secret", []),
            ("https://other.example.org/feed", [self._yushang_dns("192.168.1.1")]),
            ("/rebound", [self._yushang_dns("127.0.0.1")]),
        ):
            with self.subTest(yushang_location=yushang_location):
                yushang_conn = self._yushang_http(302, [("Location", yushang_location)])
                with patch("yushang_packs.socket.getaddrinfo", side_effect=[self._yushang_dns("8.8.8.8"), *yushang_dns_next]), \
                        patch("yushang_packs._YushangPinnedHTTPS", return_value=yushang_conn) as yushang_connect:
                    with self.assertRaises(YushangPackError):
                        yushang_fetch_pack("https://public.example.org/start", 256, {})
                    yushang_connect.assert_called_once()
                    yushang_conn.close.assert_called_once()

    def test_packed_redirect_follows_public_https_and_limits_hops_and_duplicate_locations(self):
        yushang_first = self._yushang_http(308, [("Location", "//another.example.org/current")])
        yushang_final = self._yushang_http(200, yushang_body=b"valid feed")
        with patch("yushang_packs.socket.getaddrinfo", side_effect=[self._yushang_dns("8.8.8.8"), self._yushang_dns("1.1.1.1")]) as yushang_dns, \
                patch("yushang_packs._YushangPinnedHTTPS", side_effect=[yushang_first, yushang_final]) as yushang_connect:
            self.assertEqual(yushang_fetch_pack("https://news.example.org/start", 256, {}),
                             (b"valid feed", "https://another.example.org/current"))
            self.assertEqual([yushang_call.args[0] for yushang_call in yushang_dns.call_args_list],
                             ["news.example.org.", "another.example.org."])
            self.assertEqual(yushang_connect.call_args.args[1], [(socket.AF_INET, ("1.1.1.1", 443))])
            yushang_context = yushang_connect.call_args.args[2]
            self.assertTrue(yushang_context.check_hostname)
            self.assertEqual(yushang_context.verify_mode, ssl.CERT_REQUIRED)
            self.assertIsNone(yushang_context.keylog_filename)
            yushang_final.request.assert_called_once_with("GET", "/current", headers={})
        for yushang_locations, yushang_limit in (([("Location", "/same")], 5),
                                                ([("Location", "/a"), ("Location", "/b")], 1)):
            yushang_conn = self._yushang_http(302, yushang_locations)
            with patch("yushang_packs.socket.getaddrinfo", return_value=self._yushang_dns("8.8.8.8")), \
                    patch("yushang_packs._YushangPinnedHTTPS", return_value=yushang_conn) as yushang_connect:
                with self.assertRaises(YushangPackError):
                    yushang_fetch_pack("https://news.example.org/start", 256, {})
                self.assertEqual(yushang_connect.call_count, yushang_limit)
                self.assertEqual(yushang_conn.close.call_count, yushang_limit)

    def test_pack_fetch_reads_at_most_limit_plus_one_and_closes(self):
        yushang_conn = self._yushang_http(200, yushang_body=b"x" * 257)
        with patch("yushang_packs._YushangPinnedHTTPS", return_value=yushang_conn), \
                patch("yushang_packs.socket.getaddrinfo", return_value=self._yushang_dns("8.8.8.8")):
            yushang_body, _ = yushang_fetch_pack("https://news.example.org/feed", 256, {})
        self.assertEqual(len(yushang_body), 257)
        yushang_conn.getresponse.return_value.__enter__.return_value.read1.assert_called_once_with(257)
        yushang_conn.close.assert_called_once()
        yushang_packed = YushangSource("Packed", "https://news.example.org/feed", None, "", 300, yushang_pack_source=True)
        with patch("yushang_collector.yushang_fetch_pack", return_value=(b"x" * (4 * 1024 * 1024 + 1), "")):
            with self.assertRaisesRegex(ValueError, "4 MiB"):
                _yushang_fetch(yushang_packed)


class YushangCollectorTests(unittest.TestCase):
    def setUp(self):
        yushang_temp = tempfile.TemporaryDirectory()
        self.addCleanup(yushang_temp.cleanup)
        self.yushang_root = Path(yushang_temp.name)
        self.yushang_config = self.yushang_root / "feeds.json"
        self.yushang_db = self.yushang_root / "news.sqlite3"
        self.yushang_feed = self.yushang_root / "feed.xml"
        self.yushang_api_key = None
        self.yushang_opener = build_opener(ProxyHandler({}))

    def _yushang_write_feed(self, *yushang_items):
        yushang_next = self.yushang_root / "next.xml"
        yushang_next.write_bytes(_yushang_rss(*yushang_items))
        yushang_next.replace(self.yushang_feed)

    def _yushang_configure(self, *yushang_sources):
        self.yushang_config.write_text(json.dumps({"sources": yushang_sources}), encoding="utf-8")

    @contextlib.contextmanager
    def _yushang_process(self):
        yushang_cmd = [sys.executable, "-B", str(_YUSHANG_SCRIPT), "--port", "0", "--db", str(self.yushang_db),
                      "--config", str(self.yushang_config)]
        yushang_stdout = self.yushang_root / "server-stdout.log"
        with yushang_stdout.open("w+") as yushang_out, subprocess.Popen(yushang_cmd, stdout=yushang_out,
                                                                           stderr=subprocess.DEVNULL) as yushang_proc:
            try:
                def _yushang_listening():
                    if yushang_proc.poll() is not None:
                        raise AssertionError(f"collector exited with status {yushang_proc.returncode}")
                    yushang_line = yushang_stdout.read_text().strip()
                    return yushang_line.removeprefix("listening on ") if yushang_line.startswith("listening on ") else None

                yushang_address = urlsplit(_yushang_wait(_yushang_listening, "collector startup timeout"))
                if self.yushang_api_key is None:
                    self.yushang_api_key = yushang_key_action(
                        self.yushang_db, {"action": "create", "name": "qa", "scope": "write"})["api_key"]
                yield f"http://127.0.0.1:{yushang_address.port}"
            finally:
                if yushang_proc.poll() is None:
                    yushang_proc.terminate()
                    try:
                        yushang_proc.wait(4)
                    except subprocess.TimeoutExpired:
                        yushang_proc.kill()

    def _yushang_get(self, yushang_url, yushang_path, yushang_code=200, **yushang_headers):
        if yushang_path.startswith("/v1/"):
            yushang_headers.setdefault("X-API-Key", self.yushang_api_key)
        yushang_req = Request(yushang_url + yushang_path, headers=yushang_headers)
        try:
            yushang_reply = self.yushang_opener.open(yushang_req, timeout=2)
        except HTTPError as yushang_exc:
            yushang_reply = yushang_exc
        with yushang_reply:
            self.assertEqual(yushang_reply.code, yushang_code)
            return json.load(yushang_reply)

    def _yushang_check_repeat(self, yushang_before, yushang_after):
        # The worker can enqueue a newly collected row between two GETs. Compare
        # all immutable data, and assert the two valid queue states separately.
        self.assertEqual(len(yushang_before),len(yushang_after))
        for yushang_left,yushang_right in zip(yushang_before,yushang_after):
            yushang_pair=[]
            for yushang_row in (dict(yushang_left),dict(yushang_right)):
                self.assertIn((yushang_row.pop('annotation_status'),yushang_row.pop('pending_annotation')),
                              [('missing',False),('pending',True)])
                yushang_pair.append(yushang_row)
            self.assertEqual(*yushang_pair)

    def test_empty_repeat_increment_history_after_restart(self):
        self._yushang_write_feed()
        self._yushang_configure({"name": "回放", "file": "feed.xml", "base_url": "https://example.org/feeds/feed.xml",
                                "poll_seconds": 1},
                               {"name": "坏源", "file": "missing.xml", "poll_seconds": 1})
        with self._yushang_process() as yushang_url:
            self.assertEqual(self._yushang_get(yushang_url, "/v1/news"),
                             {"items": [], "next_cursor": None, "has_more": False})
            _yushang_wait(lambda: self._yushang_get(yushang_url, "/healthz")["sources"]["坏源"]["status"] == "error",
                          "failed source not reported")
            self._yushang_write_feed(_yushang_item("../News/A?utm_source=rss#item", "第一条", _YUSHANG_OLD))
            def _yushang_first():
                yushang_items = self._yushang_get(yushang_url, "/v1/news")["items"]
                return yushang_items[0] if len(yushang_items) == 1 else None

            yushang_first = _yushang_wait(_yushang_first, "first article was not collected")
            self.assertEqual(yushang_first["source"], {"name": "回放", "url": "https://example.org/News/A?utm_source=rss#item"})
            self.assertEqual(yushang_first["published_at"], "2026-12-10T23:00:00.000000Z")
            self.assertEqual(yushang_first["story_id"], yushang_first["id"])
            self.assertEqual(yushang_first["story_title"], "第一条")
            self.assertEqual(yushang_first["summary"], "原版正文清洗")

            self._yushang_write_feed(_yushang_item("../News/A?utm_source=other", "不应覆盖", _YUSHANG_NEW))
            _yushang_wait(lambda: self._yushang_get(yushang_url, "/healthz")["sources"]["回放"].get("duplicates") == 1,
                          "URL variant was not counted as a duplicate")
            self._yushang_check_repeat([yushang_first], self._yushang_get(yushang_url, "/v1/news")["items"])

            self._yushang_write_feed(_yushang_item("../News/A", "旧的", _YUSHANG_NEW),
                                     _yushang_item("../News/b", "第二条", _YUSHANG_NEW),
                                     _yushang_item("../News/c", "第三条，同时", _YUSHANG_NEW),
                                     _yushang_item("../News/undated", "无时间", ""))
            yushang_query = "/v1/news?" + urlencode({"limit": 1, "published_from": "2026-12-11T07:30:00+08:00"})
            def _yushang_page():
                yushang_page = self._yushang_get(yushang_url, yushang_query)
                return yushang_page if yushang_page["has_more"] else None

            yushang_page = _yushang_wait(_yushang_page, "incremental publish-time query did not find new rows")
            self.assertEqual(yushang_page["items"][0]["title"], "第三条，同时")
            self._yushang_write_feed(_yushang_item("../News/late", "翻页期间入库", "Fri, 11 Dec 2026 07:45:00 +0800"))
            _yushang_wait(lambda: len(self._yushang_get(yushang_url, "/v1/news")["items"]) == 4, "late article did not arrive")
            yushang_inclusive = "/v1/news?" + urlencode({"published_from": "2026-12-11T08:00:00+08:00"})
            self.assertEqual(len(self._yushang_get(yushang_url, yushang_inclusive)["items"]), 2)
            yushang_next = "/v1/news?" + urlencode({"limit": 1, "cursor": yushang_page["next_cursor"]})
            yushang_page_two = self._yushang_get(yushang_url, yushang_next)
            self.assertEqual([yushang_news["title"] for yushang_news in yushang_page_two["items"]], ["第二条"])
            self.assertFalse(yushang_page_two["has_more"])
            self.assertIsNone(yushang_page_two["next_cursor"])
            self._yushang_get(yushang_url, yushang_next + "&published_from=2026-12-12T00%3A00%3A00Z", 400)
            self._yushang_get(yushang_url, "/v1/news?cursor=broken", 400)
            self._yushang_get(yushang_url, "/v1/news?limit=999", 400)
            self.assertEqual(self._yushang_get(yushang_url, "/v1/news?ticker=600000")['items'],[])
            self._yushang_get(yushang_url, "/v1/news?ticker=malformed", 400)
            self.assertEqual([r['title'] for r in self._yushang_get(yushang_url, '/v1/news?'+urlencode({'q':'第一条'}))['items']],['第一条'])
            self._yushang_get(yushang_url, "/v1/news/stream", 404)
            self._yushang_get(yushang_url, "/healthz", 403, Host="unrelated.example.org")
            yushang_before = self._yushang_get(yushang_url, "/v1/news")
        self._yushang_configure()
        with self._yushang_process() as yushang_url:
            yushang_after=self._yushang_get(yushang_url, "/v1/news")
            self._yushang_check_repeat(yushang_before.pop('items'),yushang_after.pop('items'))
            self.assertEqual(yushang_before,yushang_after)

    def test_http_fetch_redirect_uses_final_feed_as_relative_base(self):
        class _YushangHttpFeed(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == "/feed":
                    self.send_response(302)
                    self.send_header("Location", "/rss/current.xml")
                    self.end_headers()
                    return
                self.send_response(200)
                self.end_headers()
                self.wfile.write(_yushang_rss(_yushang_item("story.html", "HTTP RSS", _YUSHANG_OLD)))

            def log_message(self, format, *args):
                pass

        with ThreadingHTTPServer(("127.0.0.1", 0), _YushangHttpFeed) as yushang_feed_server:
            yushang_thread = threading.Thread(target=yushang_feed_server.serve_forever)
            yushang_thread.start()
            try:
                yushang_feed_base = f"http://127.0.0.1:{yushang_feed_server.server_address[1]}"
                self._yushang_configure({"name": "HTTP Feed", "url": yushang_feed_base + "/feed"})
                yushang_init_db(self.yushang_db)
                self.assertEqual(yushang_collect(self.yushang_db, yushang_load_config(self.yushang_config)[0]),
                                 {"inserted": 1, "duplicates": 0, "skipped": 0})
                with sqlite3.connect(self.yushang_db) as yushang_conn:
                    self.assertEqual(yushang_conn.execute("SELECT yushang_source_url FROM yushang_news").fetchone()[0],
                                     yushang_feed_base + "/rss/story.html")
            finally:
                yushang_feed_server.shutdown()
                yushang_thread.join()

    def test_atom_published_and_alternate_link(self):
        yushang_xml = b'''<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://example.org/a/">
            <entry><title>Atom headline</title><link rel="self" href="feed.xml"/>
            <link rel="alternate" href="Article"/><published>2026-12-11T16:23:05.42+08:00</published>
            <updated>2026-12-12T00:00:00Z</updated><summary>excerpt</summary></entry>
            <entry><title>Only updated</title><link href="secondary"/><updated>2026-12-12T00:00:00Z</updated></entry>
            <entry><title>No article permalink</title><link rel="self" href="feed.xml"/><published>2026-12-11T00:00:00Z</published></entry>
            </feed>'''
        self.yushang_feed.write_bytes(yushang_xml)
        self._yushang_configure({"name": "Atom", "file": "feed.xml"})
        with self._yushang_process() as yushang_url:
            yushang_list = _yushang_wait(lambda: self._yushang_get(yushang_url, "/v1/news")["items"], "Atom not loaded")
            self.assertEqual(len(yushang_list), 1)
            self.assertEqual(yushang_list[0]["published_at"], "2026-12-11T08:23:05.420000Z")
            self.assertEqual(yushang_list[0]["source"]["url"], "https://example.org/a/Article")
            self.assertEqual(yushang_list[0]["summary"], "excerpt")

    def test_reject_invalid_feed_and_do_not_touch_other_db(self):
        with self.assertRaises(YushangFeedError):
            yushang_parse_feed(b"<!DOCTYPE rss><rss><channel/></rss>", "")
        with self.assertRaises(YushangFeedError):
            yushang_parse_feed(b"<html></html>", "")
        with sqlite3.connect(self.yushang_db) as yushang_conn:
            yushang_conn.execute("CREATE TABLE original_data (item TEXT)")
            yushang_conn.execute("INSERT INTO original_data VALUES ('retained')")
        with self.assertRaisesRegex(ValueError, "another application"):
            yushang_init_db(self.yushang_db)
        with sqlite3.connect(self.yushang_db) as yushang_conn:
            self.assertEqual(yushang_conn.execute("SELECT item FROM original_data").fetchall(), [("retained",)])
            self.assertEqual(yushang_conn.execute("SELECT name FROM sqlite_master").fetchall(), [("original_data",)])


if __name__ == "__main__":
    unittest.main()

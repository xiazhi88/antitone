"""Legacy process-manager regression tests with local fixtures and isolated storage."""
from __future__ import annotations

from argparse import Namespace
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.request import ProxyHandler, Request, build_opener

from yushang_manager import _YUSHANG_MAX_SOURCES, _yushang_command, _yushang_feed_url, _yushang_url_identity

_YUSHANG_SCRIPT = Path(__file__).with_name("yushang_manager.py")


def _yushang_port():
    with socket.socket() as yushang_socket:
        yushang_socket.bind(("127.0.0.1", 0))
        return yushang_socket.getsockname()[1]


class _YushangFixture(BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.yushang_requested.set()
        if self.path == "/slow":
            self.server.yushang_gate.wait(6)
        if self.path == "/other":
            yushang_body = b'{"unmanaged":true}'
        elif self.path == "/bad":
            yushang_body = b"<html>not a feed</html>"
        else:
            yushang_body = (f"<rss><channel><item><title>Local fixture report</title><link>{self.path}/article</link>"
                            "<pubDate>Fri, 11 Dec 2026 07:00:00 +0800</pubDate></item></channel></rss>").encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(yushang_body)))
        self.end_headers()
        try:
            self.wfile.write(yushang_body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # A stop can legitimately close an in-flight feed connection.

    def log_message(self, format, *args):
        pass


class YushangManagerTests(unittest.TestCase):
    def setUp(self):
        yushang_temp = tempfile.TemporaryDirectory()
        self.addCleanup(yushang_temp.cleanup)
        self.yushang_dir = Path(yushang_temp.name) / "data directory"
        self.yushang_root = self.yushang_dir / ".yushang-manager"
        # Copy standalone runtime assets only; the old manager's fixture never
        # depends on desktop resources or contacts the distributed feed URLs.
        from yushang_supervisor import _YUSHANG_NAME
        yushang_resources = Path(yushang_temp.name) / "采集资源 resources"
        yushang_resources.mkdir()
        self.yushang_manager = yushang_resources / _YUSHANG_SCRIPT.name
        for yushang_file in _YUSHANG_SCRIPT.parent.iterdir():
            if _YUSHANG_NAME.fullmatch(yushang_file.name) and yushang_file.name != 'default-feeds.json':
                shutil.copyfile(yushang_file, yushang_resources / yushang_file.name)
        self.yushang_manifest = yushang_resources / "default-feeds.json"
        self._yushang_defaults()
        self.yushang_fixture = ThreadingHTTPServer(("127.0.0.1", 0), _YushangFixture)
        self.yushang_fixture.yushang_gate = threading.Event()
        self.yushang_fixture.yushang_requested = threading.Event()
        yushang_http_thread = threading.Thread(target=self.yushang_fixture.serve_forever, daemon=True)
        yushang_http_thread.start()
        self.addCleanup(self._yushang_close_fixture)
        self.yushang_port = _yushang_port()
        self.yushang_url = f"http://127.0.0.1:{self.yushang_port}"
        self.yushang_feed = f"http://127.0.0.1:{self.yushang_fixture.server_port}"
        self.yushang_opener = build_opener(ProxyHandler({}))
        self.yushang_api_key = None
        self.addCleanup(self._yushang_clean_managed)

    def _yushang_defaults(self, *yushang_sources):
        self.yushang_manifest.write_text(json.dumps({"sources": yushang_sources}), encoding="utf-8")

    def _yushang_close_fixture(self):
        self.yushang_fixture.yushang_gate.set()
        self.yushang_fixture.shutdown()
        self.yushang_fixture.server_close()

    def _yushang_clean_managed(self):
        if self.yushang_root.exists():
            self._yushang_cli("stop", yushang_expected=None)

    def _yushang_cli(self, yushang_action, yushang_entry=None, *, yushang_expected=0, yushang_port=None,
                     yushang_dir=None, yushang_raw=None):
        yushang_result = subprocess.run(
            [sys.executable, "-I", "-S", "-B", "-X", "utf8", str(self.yushang_manager), "--data-dir",
             str(yushang_dir or self.yushang_dir),
             "--port", str(yushang_port or self.yushang_port), yushang_action],
            input=json.dumps(yushang_entry) if yushang_raw is None else yushang_raw,
            capture_output=True, text=True, timeout=12,
        )
        self.assertEqual(yushang_result.stderr, "")
        self.assertEqual(len(yushang_result.stdout.splitlines()), 1, yushang_result.stdout)
        if yushang_expected is not None:
            self.assertEqual(yushang_result.returncode, yushang_expected, yushang_result.stdout)
        return json.loads(yushang_result.stdout)

    def _yushang_get(self, yushang_path):
        yushang_request = Request(self.yushang_url + yushang_path)
        if yushang_path.startswith("/v1/"):
            if self.yushang_api_key is None:
                yushang_token = self._yushang_get("/admin/api/state")["csrf"]
                yushang_create = Request(
                    self.yushang_url + "/admin/api/keys",
                    data=json.dumps({"action": "create", "name": "qa", "scope": "write"}).encode(),
                    headers={"Content-Type": "application/json", "Origin": self.yushang_url,
                             "X-Antitone-CSRF": yushang_token},
                )
                with self.yushang_opener.open(yushang_create, timeout=2) as yushang_reply:
                    self.yushang_api_key = json.load(yushang_reply)["api_key"]
            yushang_request.add_unredirected_header("X-API-Key", self.yushang_api_key)
        with self.yushang_opener.open(yushang_request, timeout=2) as yushang_reply:
            return json.load(yushang_reply)

    def _yushang_wait_source(self, yushang_name, yushang_status, **yushang_fields):
        yushang_deadline = time.monotonic() + 6
        while time.monotonic() < yushang_deadline:
            yushang_result = self._yushang_cli("status")
            for yushang_source in yushang_result["sources"]:
                if (yushang_source["name"] == yushang_name and yushang_source["status"] == yushang_status and
                        all(yushang_source.get(yushang_key) == yushang_value
                            for yushang_key, yushang_value in yushang_fields.items())):
                    return yushang_source
            time.sleep(0.05)
        self.fail(f"source {yushang_name} did not report {yushang_status}")

    def _yushang_pack(self, yushang_version=1, yushang_sources=None, *, yushang_id="community.testing", yushang_name="社区样包"):
        return json.dumps({"schema": "antitone.sources/v1", "id": yushang_id, "version": yushang_version,
                           "name": yushang_name, "sources": yushang_sources if yushang_sources is not None else [
                               self._yushang_public("Pack One", "/first")]}, ensure_ascii=False)

    @staticmethod
    def _yushang_public(yushang_name, yushang_path, yushang_category="财经"):
        return {"name": yushang_name, "url": "https://example.org" + yushang_path, "category": yushang_category}

    def _yushang_preview(self, yushang_pack, **yushang_kwargs):
        return self._yushang_cli("preview", {"pack": yushang_pack}, **yushang_kwargs)["preview"]

    def _yushang_apply(self, yushang_pack, yushang_preview=None, **yushang_kwargs):
        yushang_preview = yushang_preview if yushang_preview is not None else self._yushang_preview(yushang_pack)
        return self._yushang_cli("apply", {"pack": yushang_pack, "revision": yushang_preview["revision"]}, **yushang_kwargs)

    def test_channel_switch_is_local_explicit_and_stopped_only(self):
        state = self._yushang_cli('status')
        self.assertTrue(state['channels'] and all(not c['enabled'] for c in state['channels']))
        key = state['channels'][0]['id']
        self._yushang_cli('channels',{'channels':['unknown']}, yushang_expected=1)
        self._yushang_cli('channels',{'channels':[key,key]}, yushang_expected=1)
        self._yushang_cli('channels',{'channels':[key]})
        self.assertEqual([c['id'] for c in self._yushang_cli('status')['channels'] if c['enabled']], [key])
        self._yushang_cli('channels',{'channels':[]})
        self._yushang_cli('start')
        self._yushang_cli('channels',{'channels':[key]},yushang_expected=1)
        self.assertTrue(all(not c['enabled'] for c in self._yushang_cli('stop')['channels']))

    def test_pack_fresh_preview_no_config_write_or_network_first_apply_once(self):
        yushang_seed = {"name": "默认", "url": self.yushang_feed + "/seed"}
        self._yushang_defaults(yushang_seed)
        yushang_config = self.yushang_root / "feeds.json"
        yushang_source = {"name": "HKEX", "url": "https://www.hkex.com.hk/Services/RSS-Feeds/News-Releases?sc_lang=en",
                           "category": "公告"}
        yushang_pack = self._yushang_pack(yushang_sources=[yushang_source])
        yushang_result = self._yushang_cli("preview", {"pack": yushang_pack})
        yushang_preview = yushang_result["preview"]
        self.assertEqual(yushang_result["sources"], [{**yushang_seed, "status": "pending"}])
        self.assertRegex(yushang_preview["revision"], r"^[0-9a-f]{64}$")
        self.assertEqual(yushang_preview, {"id": "community.testing", "name": "社区样包", "version": 1,
                                          "revision": yushang_preview["revision"], "can_apply": True,
                                          "unchanged": False, "added": [yushang_source],
                                          "changed": [], "removed": [], "conflicts": []})
        self.assertEqual(self._yushang_preview(yushang_pack), yushang_preview)
        self.assertFalse(yushang_config.exists())
        yushang_applied = self._yushang_apply(yushang_pack, yushang_preview)
        self.assertTrue(yushang_applied["applied"])
        self.assertEqual(yushang_applied["state"], "stopped")
        self.assertEqual(yushang_applied["sources"], [{**yushang_seed, "status": "pending"},
                                                     {**yushang_source, "status": "pending"}])
        yushang_before = yushang_config.read_bytes(), yushang_config.stat().st_mtime_ns
        yushang_duplicate = self._yushang_preview(yushang_pack)
        self.assertTrue(yushang_duplicate["unchanged"])
        self.assertTrue(yushang_duplicate["can_apply"])
        self.assertTrue(self._yushang_apply(yushang_pack, yushang_duplicate)["applied"])
        self.assertEqual((yushang_config.read_bytes(), yushang_config.stat().st_mtime_ns), yushang_before)
        self.assertFalse(self.yushang_fixture.yushang_requested.is_set())
        self.assertFalse((self.yushang_root / "news.sqlite3").exists())
        self.assertFalse((self.yushang_root / "ticket.json").exists())

    def test_pack_updates_only_its_owned_sources_preserves_history_and_allows_higher_fix(self):
        yushang_keep = self._yushang_public("Keep", "/keep")
        yushang_old = self._yushang_public("Update", "/old")
        yushang_rename = self._yushang_public("Rename me", "/rename")
        yushang_exit = self._yushang_public("Exit", "/exit")
        yushang_old_list = [yushang_keep, yushang_old, yushang_rename, yushang_exit]
        yushang_other = self._yushang_public("Other", "/other")
        yushang_manual = {"name": "手工", "url": self.yushang_feed + "/local"}
        self.assertTrue(self._yushang_apply(self._yushang_pack(yushang_sources=yushang_old_list))["applied"])
        self.assertTrue(self._yushang_apply(self._yushang_pack(yushang_sources=[yushang_other], yushang_id="other.pack"))["applied"])
        self.assertEqual(self._yushang_cli("add", yushang_manual)["state"], "stopped")
        yushang_db = self.yushang_root / "news.sqlite3"
        with sqlite3.connect(yushang_db) as yushang_conn:
            yushang_conn.execute("CREATE TABLE saved_history (source TEXT)")
            yushang_conn.execute("INSERT INTO saved_history VALUES (?)", ("Exit",))
        yushang_db_before = yushang_db.read_bytes()
        yushang_next = self._yushang_public("Update", "/new", "政策")
        yushang_renamed = {**yushang_rename, "name": "New name"}
        yushang_added = self._yushang_public("Add", "/add")
        yushang_pack = self._yushang_pack(2, [yushang_keep, yushang_next, yushang_renamed, yushang_added])
        yushang_preview = self._yushang_preview(yushang_pack)
        self.assertEqual(yushang_preview["added"], [yushang_added])
        self.assertEqual(yushang_preview["changed"], [{**yushang_next, "old_url": yushang_old["url"]},
                                                      {**yushang_renamed, "old_url": yushang_rename["url"]}])
        self.assertEqual(yushang_preview["removed"], [yushang_exit])
        self.assertEqual(yushang_preview["conflicts"], [])
        yushang_applied = self._yushang_apply(yushang_pack, yushang_preview)
        self.assertEqual(yushang_applied["sources"], [{**yushang_source, "status": "pending"} for yushang_source in
            (yushang_keep, yushang_next, yushang_renamed, yushang_added, yushang_other, yushang_manual)])
        yushang_config = self.yushang_root / "feeds.json"
        yushang_before = yushang_config.read_bytes()
        for yushang_rejected in (self._yushang_pack(1, yushang_old_list), yushang_pack + " ",
                                  self._yushang_pack(2, yushang_old_list)):
            yushang_preview = self._yushang_preview(yushang_rejected)
            self.assertTrue(yushang_preview["conflicts"])
            self.assertFalse(yushang_preview["can_apply"])
            self.assertNotIn("applied", self._yushang_apply(yushang_rejected, yushang_preview, yushang_expected=1))
            self.assertEqual(yushang_config.read_bytes(), yushang_before)
        self.assertTrue(self._yushang_apply(self._yushang_pack(3, yushang_old_list))["applied"])
        self.assertEqual(yushang_db.read_bytes(), yushang_db_before)

    def test_pack_conflicts_with_other_owners_and_total_capacity(self):
        yushang_seed = self._yushang_public("Bundled", "/seed")
        self._yushang_defaults({yushang_key: yushang_seed[yushang_key] for yushang_key in ("name", "url")})
        yushang_installed = self._yushang_public("Pack One", "/first")
        self.assertTrue(self._yushang_apply(self._yushang_pack())["applied"])
        yushang_manual = self._yushang_public("Manual", "/manual")
        self._yushang_cli("add", {yushang_key: yushang_manual[yushang_key] for yushang_key in ("name", "url")})
        yushang_file = self.yushang_root / "feeds.json"
        yushang_before = yushang_file.read_bytes()
        yushang_new = self._yushang_pack(yushang_id="other.pack", yushang_sources=[
            {**yushang_installed, "url": "https://example.org/fresh"},
            {**yushang_manual, "name": "Alias", "url": "HTTPS://EXAMPLE.ORG.:443/manual"},
            yushang_seed,
        ])
        yushang_preview = self._yushang_preview(yushang_new)
        self.assertEqual(len(yushang_preview["conflicts"]), 4)
        self.assertFalse(yushang_preview["can_apply"])
        self.assertNotIn("applied", self._yushang_apply(yushang_new, yushang_preview, yushang_expected=1))
        self.assertEqual(yushang_file.read_bytes(), yushang_before)
        yushang_rows = [self._yushang_public(f"Filler {yushang_i}", f"/filler{yushang_i}") for yushang_i in range(31)]
        yushang_overflow = self._yushang_pack(2, yushang_rows)
        self.assertIn("at most 32 sources are allowed after merging", self._yushang_preview(yushang_overflow)["conflicts"])
        self.assertFalse(self._yushang_preview(yushang_overflow)["can_apply"])
        self.assertEqual(len(self._yushang_apply(self._yushang_pack(2, yushang_rows[:-1]))["sources"]), 32)

    def test_pack_preview_revision_is_bound_to_raw_text_storage_port_and_concurrent_writes(self):
        yushang_pack = self._yushang_pack()
        yushang_preview = self._yushang_preview(yushang_pack)
        self.assertIn("stale", self._yushang_apply(yushang_pack + " ", yushang_preview, yushang_expected=1)["message"])
        self.assertIn("stale", self._yushang_apply(yushang_pack, yushang_preview, yushang_expected=1,
                                                    yushang_port=_yushang_port())["message"])
        self.assertIn("stale", self._yushang_apply(yushang_pack, yushang_preview, yushang_expected=1,
                                                    yushang_dir=self.yushang_dir.parent / "other")["message"])
        self._yushang_cli("add", {"name": "手工", "url": self.yushang_feed + "/manual"})
        yushang_file = self.yushang_root / "feeds.json"
        yushang_before = yushang_file.read_bytes()
        self.assertIn("stale", self._yushang_apply(yushang_pack, yushang_preview, yushang_expected=1)["message"])
        self.assertEqual(yushang_file.read_bytes(), yushang_before)
        yushang_packs = [self._yushang_pack(yushang_sources=[self._yushang_public(f"Source {yushang_i}", f"/s{yushang_i}")],
                                          yushang_id=f"pack-{yushang_i}") for yushang_i in range(4)]
        yushang_previews = [self._yushang_preview(yushang_candidate) for yushang_candidate in yushang_packs]
        with ThreadPoolExecutor(max_workers=4) as yushang_pool:
            yushang_results = list(yushang_pool.map(lambda yushang_pair: self._yushang_apply(*yushang_pair, yushang_expected=None),
                                                     zip(yushang_packs, yushang_previews)))
        self.assertEqual(sum(yushang_row.get("applied", False) for yushang_row in yushang_results), 1)
        self.assertEqual(sum("stale" in yushang_row.get("message", "") for yushang_row in yushang_results), 3)
        self.assertEqual(len(self._yushang_cli("status")["sources"]), 2)

    def test_pack_apply_requires_stopped_worker_and_unoccupied_port(self):
        yushang_pack = self._yushang_pack()
        self._yushang_cli("status")
        yushang_file = self.yushang_root / "feeds.json"
        yushang_before = yushang_file.read_bytes()
        yushang_stopped = self._yushang_preview(yushang_pack)
        self.assertEqual(self._yushang_cli("start")["state"], "running")  # Empty fixture, no requests.
        yushang_running = self._yushang_preview(yushang_pack)
        self.assertFalse(yushang_running["can_apply"])
        self.assertIn("must be stopped", self._yushang_apply(yushang_pack, yushang_stopped, yushang_expected=1)["message"])
        self.assertEqual(self._yushang_cli("stop")["state"], "stopped")
        self.assertIn("stale", self._yushang_apply(yushang_pack, yushang_running, yushang_expected=1)["message"])
        yushang_external_port = self.yushang_fixture.server_port
        yushang_external = self._yushang_preview(yushang_pack, yushang_port=yushang_external_port)
        self.assertFalse(yushang_external["can_apply"])
        self.assertIn("must be stopped", self._yushang_apply(yushang_pack, yushang_external, yushang_expected=1,
                                                              yushang_port=yushang_external_port)["message"])
        self.assertEqual(yushang_file.read_bytes(), yushang_before)
        self.assertFalse(self.yushang_fixture.yushang_requested.is_set())

    def test_pack_orphaned_launch_requires_explicit_stop(self):
        self._yushang_cli("status")
        yushang_ticket = self.yushang_root / "ticket.json"
        yushang_ticket.write_text(json.dumps({"generation": "a" * 32, "port": self.yushang_port}), encoding="utf-8")
        os.chmod(yushang_ticket, 0o600)
        yushang_pack = self._yushang_pack()
        yushang_orphan = self._yushang_preview(yushang_pack)
        self.assertFalse(yushang_orphan["can_apply"])
        self.assertIn("must be stopped", self._yushang_apply(yushang_pack, yushang_orphan, yushang_expected=1)["message"])
        self.assertEqual(self._yushang_cli("stop")["state"], "stopped")
        self.assertIn("stale", self._yushang_apply(yushang_pack, yushang_orphan, yushang_expected=1)["message"])
        self.assertTrue(self._yushang_apply(yushang_pack)["applied"])

    def test_pack_worker_does_not_dial_private_dns_or_reuse_retired_health(self):
        # Inject mock DNS only into the copied resources; no public services are requested.
        yushang_module = self.yushang_manager.with_name("yushang_packs.py")
        with yushang_module.open("a", encoding="utf-8") as yushang_stream:
            yushang_stream.write('''\n\ndef _yushang_fake_dns(yushang_host, yushang_port, *yushang_args):
    if yushang_host != "example.org." or yushang_port != 443:
        raise AssertionError("unexpected DNS call")
    return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("127.0.0.1", 443))]

socket.getaddrinfo = _yushang_fake_dns
''')
        yushang_pack = self._yushang_pack()
        self.assertTrue(self._yushang_apply(yushang_pack)["applied"])
        self.assertEqual(self._yushang_cli("start")["state"], "running")
        yushang_health = self._yushang_wait_source("Pack One", "error", error="YushangPackError")
        self.assertIn("last_checked", yushang_health)
        self.assertEqual(self._yushang_get("/healthz")["sources"]["Pack One"]["error"], "YushangPackError")
        self.assertEqual(self._yushang_cli("stop")["sources"], [yushang_health])
        yushang_changed = self._yushang_public("Pack One", "/next")
        self.assertEqual(self._yushang_apply(self._yushang_pack(2, [yushang_changed]))["sources"],
                         [{**yushang_changed, "status": "pending"}])
        self.assertEqual(self._yushang_cli("status")["sources"], [{**yushang_changed, "status": "pending"}])
        self.assertFalse(self.yushang_fixture.yushang_requested.is_set())

    def test_pack_apply_replacement_failure_keeps_source_owners_and_retry_revision(self):
        yushang_installed = self._yushang_pack()
        self.assertTrue(self._yushang_apply(yushang_installed)["applied"])
        yushang_file = self.yushang_root / "feeds.json"
        yushang_before = yushang_file.read_bytes()
        yushang_pack = self._yushang_pack(2, [self._yushang_public("Pack One", "/changed")])
        yushang_preview = self._yushang_preview(yushang_pack)
        with patch("yushang_manager.os.replace", side_effect=OSError("test replacement failure")):
            yushang_result = _yushang_command(Namespace(command="apply", data_dir=self.yushang_dir, port=self.yushang_port),
                                               {"pack": yushang_pack, "revision": yushang_preview["revision"]})
        self.assertEqual(yushang_result["state"], "error")
        self.assertNotIn("applied", yushang_result)
        self.assertEqual(yushang_file.read_bytes(), yushang_before)
        self.assertFalse(any(self.yushang_root.glob(".write-*")))
        self.assertTrue(self._yushang_preview(yushang_installed)["unchanged"])
        self.assertTrue(self._yushang_apply(yushang_pack, yushang_preview)["applied"])
        self.assertFalse((self.yushang_root / "news.sqlite3").exists())

    def test_pack_validation_enforces_schema_limits_duplicates_and_transport_envelope(self):
        yushang_valid = self._yushang_pack()
        yushang_config = self.yushang_root / "feeds.json"
        yushang_source = self._yushang_public("Pack One", "/first")
        for yushang_bad in (
            yushang_valid.replace('"version": 1', '"version": 1, "version": 2'),
            yushang_valid.replace('"category":', '"url": "https://example.org/duplicate", "category":'),
            yushang_valid.replace('antitone.sources/v1', 'antitone.sources/v2'),
            yushang_valid.replace('"schema":', '"subscription": "https://example.org", "schema":'),
            yushang_valid.replace('"category":', '"file": "local.xml", "category":'),
            *(self._yushang_pack(yushang_version) for yushang_version in (0, -1, 2147483648, True, 1.0, float('nan'))),
            *(self._yushang_pack(yushang_id=yushang_id) for yushang_id in ("a", "Aaa", "1ab", "abc_1", "a" * 65)),
            self._yushang_pack(yushang_name="中" * 121), self._yushang_pack(yushang_name="control\u202e"),
            self._yushang_pack(yushang_sources=[]), self._yushang_pack(yushang_sources=[yushang_source] * 33),
            self._yushang_pack(yushang_sources=[{**yushang_source, "name": "中" * 121}]),
            self._yushang_pack(yushang_sources=[{**yushang_source, "category": "中" * 41}]),
            self._yushang_pack(yushang_sources=[{**yushang_source, "category": None}]),
            self._yushang_pack(yushang_sources=[yushang_source, {**yushang_source, "url": "https://example.org/other"}]),
            self._yushang_pack(yushang_sources=[yushang_source, {**yushang_source, "name": "Duplicate",
                                                                 "url": "https://EXAMPLE.ORG.:443/first"}]),
            yushang_valid + " " * (65537 - len(yushang_valid.encode("utf-8"))),
            yushang_valid + "\ud800",
        ):
            with self.subTest(yushang_bad=yushang_bad[:300]):
                yushang_result = self._yushang_cli("preview", {"pack": yushang_bad}, yushang_expected=1)
                self.assertNotIn("preview", yushang_result)
                self.assertNotIn("applied", yushang_result)
        self.assertIn("repeat keys", self._yushang_cli("preview", yushang_raw='{"pack":"{}","pack":"{}"}',
                                                         yushang_expected=1)["message"])
        self._yushang_cli("preview", {"pack": yushang_valid, "revision": None}, yushang_expected=1)
        self._yushang_cli("preview", {"pack": json.loads(yushang_valid)}, yushang_expected=1)
        for yushang_entry in ({"pack": yushang_valid}, {"pack": yushang_valid, "revision": "bad"},
                               {"pack": yushang_valid, "revision": "0" * 64, "file": "x"}):
            self._yushang_cli("apply", yushang_entry, yushang_expected=1)
        yushang_limit = yushang_valid + " " * (65536 - len(yushang_valid.encode("utf-8")))
        self.assertTrue(self._yushang_preview(yushang_limit)["can_apply"])
        self.assertEqual(self._yushang_preview(self._yushang_pack(yushang_sources=[{**yushang_source, "category": ""}]))
                         ["added"][0]["category"], "")
        self.assertFalse(yushang_config.exists())
        self.assertFalse(self.yushang_fixture.yushang_requested.is_set())

    def test_defaults_are_persisted_pending_and_poll_only_on_start(self):
        yushang_seed = {"name": "本地默认来源", "url": self.yushang_feed + "/seeded"}
        self._yushang_defaults(yushang_seed)
        yushang_config = self.yushang_root / "feeds.json"
        yushang_pending = {**yushang_seed, "status": "pending"}
        self.assertFalse(yushang_config.exists())
        with ThreadPoolExecutor(max_workers=4) as yushang_pool:
            yushang_statuses = list(yushang_pool.map(lambda _: self._yushang_cli("status"), range(4)))
        for status in yushang_statuses:
            channels=status.pop('channels');self.assertTrue(channels and all(not row['enabled'] for row in channels))
        self.assertEqual(yushang_statuses, [{"state": "stopped", "address": self.yushang_url,
                                            "sources": [yushang_pending]}] * 4)
        self.assertEqual(json.loads(yushang_config.read_bytes()), {"sources": [yushang_seed]})
        yushang_before = yushang_config.read_bytes()
        self._yushang_defaults(yushang_seed, {"name": "随包新增", "url": self.yushang_feed + "/new"})
        self.assertEqual(self._yushang_cli("status")["sources"], [yushang_pending])
        self.assertEqual(self._yushang_cli("add", yushang_seed)["sources"], [yushang_pending])
        self.assertEqual(yushang_config.read_bytes(), yushang_before)
        self.assertFalse(self.yushang_fixture.yushang_requested.is_set())
        self.assertFalse((self.yushang_root / "news.sqlite3").exists())
        self.assertEqual(self._yushang_cli("start")["state"], "running")
        self.assertTrue(self.yushang_fixture.yushang_requested.wait(3))
        self.assertEqual(self._yushang_wait_source(yushang_seed["name"], "ok")["inserted"], 1)
        self.assertEqual(len(self._yushang_get("/v1/news")["items"]), 1)

    def test_existing_and_explicitly_empty_settings_are_authoritative(self):
        self._yushang_defaults()
        self._yushang_cli("status")
        yushang_config = self.yushang_root / "feeds.json"
        # Even an unreadable/invalid bundle must not force parsing the defaults
        # or rewriting an existing user's config.
        self.yushang_manifest.write_bytes(b"not json")
        for yushang_entries in ([{"name": "旧来源", "url": self.yushang_feed + "/custom"}], []):
            yushang_before = json.dumps({"sources": yushang_entries}, indent=2).encode()
            yushang_config.write_bytes(yushang_before)
            self.assertEqual(self._yushang_cli("status")["sources"],
                             [{**yushang_entry, "status": "pending"} for yushang_entry in yushang_entries])
            self.assertEqual(yushang_config.read_bytes(), yushang_before)
        self.assertEqual(self._yushang_cli("start")["state"], "running")
        self.assertEqual(self._yushang_get("/healthz")["sources"], {})
        self.assertFalse(self.yushang_fixture.yushang_requested.is_set())

    def test_bad_settings_are_reported_and_never_overwritten_by_defaults(self):
        self._yushang_cli("status")
        self._yushang_defaults({"name": "默认来源", "url": self.yushang_feed + "/seed"})
        yushang_config = self.yushang_root / "feeds.json"
        for yushang_before in (b"not json", b"null", b'{"sources": [], "sources": []}'):
            yushang_config.write_bytes(yushang_before)
            self.assertEqual(self._yushang_cli("start", yushang_expected=1)["state"], "error")
            self.assertEqual(yushang_config.read_bytes(), yushang_before)
        self.assertFalse((self.yushang_root / "news.sqlite3").exists())
        self.assertFalse(self.yushang_fixture.yushang_requested.is_set())

    def test_bad_bundle_is_reported_before_config_is_created(self):
        yushang_seed = {"name": "有效来源", "url": self.yushang_feed + "/seed"}
        yushang_config = self.yushang_root / "feeds.json"
        self.yushang_manifest.unlink()
        self.assertIn("default-feeds.json", self._yushang_cli("status", yushang_expected=1)["message"])
        for yushang_bad in (b"not json", b'{"sources": [], "sources": []}',
                            {"sources": [yushang_seed, {"name": "坏源", "url": "file:///local.xml"}]},
                            {"sources": [yushang_seed, {**yushang_seed, "name": "同地址"}]},
                            {"sources": [yushang_seed, {**yushang_seed, "url": self.yushang_feed + "/other"}]}):
            with self.subTest(yushang_bad=yushang_bad):
                self.yushang_manifest.write_bytes(yushang_bad if isinstance(yushang_bad, bytes) else json.dumps(yushang_bad).encode())
                self.assertIn("default-feeds.json", self._yushang_cli("start", yushang_expected=1)["message"])
                self.assertFalse(yushang_config.exists())
                self.assertFalse((self.yushang_root / "news.sqlite3").exists())
        self._yushang_defaults(yushang_seed)
        self.assertEqual(self._yushang_cli("status")["sources"], [{**yushang_seed, "status": "pending"}])
        self.assertFalse(self.yushang_fixture.yushang_requested.is_set())

    def test_defaults_leave_room_for_manual_add(self):
        yushang_entries = [{"name": f"默认来源 {yushang_index}", "url": self.yushang_feed + f"/{yushang_index}"}
                           for yushang_index in range(_YUSHANG_MAX_SOURCES)]
        self._yushang_defaults(*yushang_entries)
        self.assertIn("default-feeds.json", self._yushang_cli("status", yushang_expected=1)["message"])
        self.assertFalse((self.yushang_root / "feeds.json").exists())
        self._yushang_defaults(*yushang_entries[:-1])
        self.assertEqual(len(self._yushang_cli("status")["sources"]), _YUSHANG_MAX_SOURCES - 1)
        yushang_out = self._yushang_cli("add", yushang_entries[-1])
        self.assertEqual(yushang_out["state"], "stopped")
        self.assertEqual(len(yushang_out["sources"]), _YUSHANG_MAX_SOURCES)
        self.assertEqual(len(self._yushang_cli("add", {"name": "超限", "url": self.yushang_feed + "/overflow"},
                                              yushang_expected=1)["sources"]), _YUSHANG_MAX_SOURCES)
        self.assertFalse(self.yushang_fixture.yushang_requested.is_set())

    def test_detached_live_add_duplicate_stop_and_restart(self):
        status=self._yushang_cli("status")
        channels=status.pop('channels')
        self.assertTrue(channels and all(not ch['enabled'] for ch in channels))
        self.assertEqual(status, {"state": "stopped", "address": self.yushang_url, "sources": []})
        self.assertEqual(self._yushang_cli("start")["state"], "running")
        self.assertEqual(self._yushang_get("/v1/news")["items"], [])
        yushang_ticket_path = self.yushang_root / "ticket.json"
        yushang_ticket = yushang_ticket_path.read_bytes()
        self.assertEqual(self._yushang_cli("start")["state"], "running")
        self.assertEqual(yushang_ticket_path.read_bytes(), yushang_ticket)

        yushang_checked_after = datetime.now(timezone.utc)
        yushang_entry = {"name": "本地源", "url": self.yushang_feed + "/slow"}
        self.assertEqual(self._yushang_cli("add", yushang_entry)["state"], "running")
        self.assertEqual(self._yushang_get("/v1/news")["items"], [])
        # Both launching and adding CLI invocations have exited with their stdout/stderr closed.
        self.yushang_fixture.yushang_gate.set()
        yushang_health = self._yushang_wait_source("本地源", "ok")
        self.assertEqual(yushang_health["last_checked"], yushang_health["last_success"])
        self.assertGreaterEqual(datetime.fromisoformat(yushang_health["last_checked"].replace("Z", "+00:00")),
                                yushang_checked_after)
        self.assertEqual([yushang_health[yushang_field] for yushang_field in ("inserted", "duplicates", "skipped")], [1, 0, 0])
        yushang_items = self._yushang_get("/v1/news")
        self.assertEqual(len(yushang_items["items"]), 1)

        self.assertEqual(self._yushang_cli("add", yushang_entry)["sources"], [yushang_health])
        yushang_conflict = self._yushang_cli("add", {**yushang_entry, "name": "重复 URL"}, yushang_expected=1)
        self.assertEqual(yushang_conflict["state"], "error")
        self.assertEqual(yushang_conflict["sources"], [yushang_health])
        self.assertEqual(self._yushang_cli("stop")["state"], "stopped")
        self.assertEqual(self._yushang_cli("stop")["sources"], [yushang_health])
        self.assertEqual(self._yushang_cli("status")["sources"], [yushang_health])
        self.assertEqual(self._yushang_cli("start")["state"], "running")
        self.assertNotEqual(yushang_ticket_path.read_bytes(), yushang_ticket)
        yushang_restarted = self._yushang_wait_source("本地源", "ok", duplicates=1, inserted=0)
        self.assertGreater(yushang_restarted["last_checked"], yushang_health["last_checked"])
        # A new feed can still be between insertion and scheduling on the
        # initial GET. Wait for the restored worker and compare every field.
        yushang_original=yushang_items['items'][0]
        self.assertIn((yushang_original['annotation_status'],yushang_original['pending_annotation']),
                      [('missing',False),('pending',True)])
        yushang_original.update(annotation_status='pending',pending_annotation=True)
        yushang_end=time.monotonic()+8
        while time.monotonic()<yushang_end:
            yushang_restored=self._yushang_get('/v1/news')
            if yushang_restored['items'][0]['pending_annotation']:break
            time.sleep(.05)
        self.assertEqual(yushang_restored,yushang_items)

    def test_stop_does_not_wait_for_or_insert_from_a_stalled_feed(self):
        yushang_entry = {"name": "慢来源", "url": self.yushang_feed + "/slow"}
        self.assertEqual(self._yushang_cli("add", yushang_entry)["state"], "stopped")
        self.assertEqual(self._yushang_cli("start")["state"], "running")
        self.assertTrue(self.yushang_fixture.yushang_requested.wait(3))
        self.assertEqual(self._yushang_cli("stop")["state"], "stopped")
        self.yushang_fixture.yushang_gate.set()
        with sqlite3.connect(self.yushang_root / "news.sqlite3") as yushang_conn:
            self.assertEqual(yushang_conn.execute("SELECT COUNT(*) FROM yushang_news").fetchone(), (0,))
        self.assertEqual(self._yushang_cli("status")["sources"], [{**yushang_entry, "status": "pending"}])

    def test_other_worker_or_noncollector_listener_is_external(self):
        yushang_external_port = self.yushang_fixture.server_port
        for yushang_action in ("status", "start", "stop"):
            self.assertEqual(self._yushang_cli(yushang_action, yushang_port=yushang_external_port)["state"], "external")
        self.assertFalse((self.yushang_root / "news.sqlite3").exists())
        with self.yushang_opener.open(self.yushang_feed + "/other", timeout=2) as yushang_reply:
            self.assertEqual(json.load(yushang_reply), {"unmanaged": True})

        self.assertEqual(self._yushang_cli("start")["state"], "running")
        yushang_other = self.yushang_dir.parent / "other instance"
        self.assertEqual(self._yushang_cli("stop", yushang_dir=yushang_other)["state"], "external")
        self.assertEqual(self._yushang_cli("status")["state"], "running")
        self.assertEqual(self._yushang_get("/healthz")["status"], "ok")

    def test_bad_feed_is_reported_and_does_not_block_good_feed(self):
        yushang_good = {"name": "好源", "url": self.yushang_feed + "/good"}
        yushang_bad = {"name": "坏源", "url": self.yushang_feed + "/bad"}
        self.assertEqual(self._yushang_cli("add", yushang_good)["state"], "stopped")
        self.assertEqual(self._yushang_cli("start")["state"], "running")
        self.assertEqual(self._yushang_cli("add", yushang_bad)["state"], "running")
        yushang_bad_status = self._yushang_wait_source("坏源", "error")
        self.assertEqual(yushang_bad_status["error"], "YushangFeedError")
        self.assertIn("last_checked", yushang_bad_status)
        self.assertNotIn("last_success", yushang_bad_status)
        self.assertEqual(self._yushang_wait_source("好源", "ok")["inserted"], 1)
        self.assertEqual(len(self._yushang_get("/v1/news")["items"]), 1)
        yushang_config = (self.yushang_root / "feeds.json").read_bytes()
        for yushang_url in ("file:///local.xml", "https://user:secret@example.test/feed", "http://localhost:/feed",
                             "https://[::1]invalid/feed", "https://example.test/feed#fragment", "https://example.test/%xy"):
            yushang_error = self._yushang_cli("add", {"name": "非法", "url": yushang_url}, yushang_expected=1)
            self.assertEqual(yushang_error["state"], "error")
            self.assertEqual(len(yushang_error["sources"]), 2)
            self.assertNotIn("secret", yushang_error["message"])
        self.assertEqual((self.yushang_root / "feeds.json").read_bytes(), yushang_config)
        self.assertEqual(len(self._yushang_get("/v1/news")["items"]), 1)

    def test_parallel_starts_and_adds_do_not_lose_sources(self):
        with ThreadPoolExecutor(max_workers=8) as yushang_pool:
            yushang_states = list(yushang_pool.map(lambda _: self._yushang_cli("start")["state"], range(5)))
            self.assertEqual(yushang_states, ["running"] * 5)
            yushang_entries = [{"name": f"来源 {yushang_index}", "url": self.yushang_feed + f"/p{yushang_index}"}
                               for yushang_index in range(8)]
            self.assertEqual(list(yushang_pool.map(lambda yushang_entry: self._yushang_cli("add", yushang_entry)["state"],
                                                   yushang_entries)), ["running"] * 8)
            yushang_states = list(yushang_pool.map(lambda _: self._yushang_cli("stop")["state"], range(4)))
            self.assertEqual(yushang_states, ["stopped"] * 4)
        self.assertEqual({yushang_entry["url"] for yushang_entry in self._yushang_cli("status")["sources"]},
                         {yushang_entry["url"] for yushang_entry in yushang_entries})

    def test_failed_initial_write_leaves_no_partial_config(self):
        yushang_seed = {"name": "默认来源", "url": self.yushang_feed + "/seed"}
        self._yushang_defaults(yushang_seed)
        with patch("yushang_manager._YUSHANG_DEFAULT_FEEDS", self.yushang_manifest), \
                patch("yushang_manager.os.replace", side_effect=OSError("test replacement failure")):
            with self.assertRaisesRegex(ValueError, "default sources could not be saved"):
                _yushang_command(Namespace(command="status", data_dir=self.yushang_dir, port=self.yushang_port), None)
        self.assertFalse((self.yushang_root / "feeds.json").exists())
        self.assertFalse(any(self.yushang_root.glob(".write-*")))
        self.assertFalse((self.yushang_root / "news.sqlite3").exists())
        self.assertEqual(self._yushang_cli("status")["sources"], [{**yushang_seed, "status": "pending"}])
        self.assertFalse(self.yushang_fixture.yushang_requested.is_set())

    def test_failed_atomic_replace_preserves_config_and_leaves_db_untouched(self):
        yushang_original = {"name": "原来源", "url": self.yushang_feed + "/saved"}
        self.assertEqual(self._yushang_cli("add", yushang_original)["state"], "stopped")
        yushang_config = self.yushang_root / "feeds.json"
        yushang_before = yushang_config.read_bytes()
        with patch("yushang_manager.os.replace", side_effect=OSError("test replacement failure")):
            yushang_result = _yushang_command(Namespace(command="add", data_dir=self.yushang_dir, port=self.yushang_port),
                                               {"name": "新来源", "url": self.yushang_feed + "/next"})
        self.assertEqual(yushang_result["state"], "error")
        self.assertEqual(yushang_result["sources"], [{**yushang_original, "status": "pending"}])
        self.assertEqual(yushang_config.read_bytes(), yushang_before)
        self.assertFalse(any(self.yushang_root.glob(".write-*")))
        self.assertFalse((self.yushang_root / "news.sqlite3").exists())

    def test_source_bounds_and_no_network_before_start(self):
        with ThreadPoolExecutor(max_workers=8) as yushang_pool:
            yushang_entries = [{"name": f"Feed {yushang_index}", "url": self.yushang_feed + f"/p{yushang_index}"}
                               for yushang_index in range(_YUSHANG_MAX_SOURCES)]
            self.assertEqual(list(yushang_pool.map(lambda yushang_entry: self._yushang_cli("add", yushang_entry)["state"],
                                                   yushang_entries)), ["stopped"] * _YUSHANG_MAX_SOURCES)
        yushang_out = self._yushang_cli("add", {"name": "overflow", "url": self.yushang_feed + "/overflow"}, yushang_expected=1)
        self.assertEqual(len(yushang_out["sources"]), _YUSHANG_MAX_SOURCES)
        self.assertTrue(all(yushang_source["status"] == "pending" for yushang_source in yushang_out["sources"]))
        self.assertFalse((self.yushang_root / "news.sqlite3").exists())
        self.assertTrue(_yushang_feed_url("http://[::1]:8101/local.xml?q=1"))
        self.assertEqual(_yushang_url_identity("HTTPS://EXAMPLE.TEST:443"), "https://example.test/")

    @unittest.skipUnless(os.name == "posix", "POSIX permissions and symlinks")
    def test_private_state_and_db_and_reject_symlink_before_open(self):
        self.assertEqual(self._yushang_cli("start")["state"], "running")
        self.assertEqual(self._yushang_cli("stop")["state"], "stopped")
        self.assertEqual(stat.S_IMODE(self.yushang_root.stat().st_mode), 0o700)
        for yushang_path in self.yushang_root.iterdir():
            self.assertEqual(stat.S_IMODE(yushang_path.stat().st_mode), 0o600, yushang_path.name)
        yushang_db = self.yushang_root / "news.sqlite3"
        yushang_original = self.yushang_root / "original.sqlite3"
        yushang_db.rename(yushang_original)
        yushang_db.symlink_to(yushang_original)
        yushang_before = yushang_original.read_bytes()
        self.assertEqual(self._yushang_cli("start", yushang_expected=1)["state"], "error")
        self.assertEqual(yushang_original.read_bytes(), yushang_before)

    def test_wrong_database_is_not_modified_on_start(self):
        self._yushang_cli("status")
        yushang_db = self.yushang_root / "news.sqlite3"
        with sqlite3.connect(yushang_db) as yushang_conn:
            yushang_conn.execute("CREATE TABLE original (item TEXT)")
            yushang_conn.execute("INSERT INTO original VALUES ('retain')")
        os.chmod(yushang_db, 0o600)
        yushang_before = yushang_db.read_bytes()
        self.assertEqual(self._yushang_cli("start", yushang_expected=1)["state"], "error")
        self.assertEqual(yushang_db.read_bytes(), yushang_before)


if __name__ == "__main__":
    unittest.main()

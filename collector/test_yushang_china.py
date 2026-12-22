"""Offline contract fixtures; no publisher content or network required by these tests."""
from __future__ import annotations

from datetime import date, datetime, timezone
from email.message import Message
from unittest import TestCase
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlsplit
import json

import yushang_china as china
from yushang_rss import YushangRawItem


def _yushang_json(yushang_id, yushang_payload):
    return china._yushang_parse_channel(yushang_id, json.dumps(yushang_payload, ensure_ascii=False).encode())


def _yushang_sina(yushang_rows, yushang_code=0):
    return {"result": {"status": {"code": yushang_code}, "data": {"feed": {"list": yushang_rows}}}}


def _yushang_cninfo(yushang_rows, yushang_total=1):
    return {"totalAnnouncement": yushang_total, "announcements": yushang_rows}


def _yushang_csrc(yushang_rows, yushang_total=1, yushang_name="行政处罚决定"):
    return {"channelName": yushang_name, "data": {"total": yushang_total, "results": yushang_rows}}


_YUSHANG_SINA_ROW = {"id": 123, "docurl": "https://finance.sina.cn/7x24/2026-01-02/detail-sample.d.html",
                     "rich_text": "<b>【A股收盘】</b>简讯 &amp; 信息" + "公" * 150,
                     "create_time": "2026-01-02 08:30:00", "update_time": "2026-01-03 11:11:11",
                     "creator": "staff@example.test"}
_YUSHANG_CNINFO_ROW = {"adjunctUrl": "finalpage/2026-01-02/123456.PDF", "announcementTitle": "<em>示例公告</em>",
                       "secName": "示例公司", "secCode": "000001", "announcementTime": 1767283200000,
                       "announcementContent": "不得保存的上游正文"}
_YUSHANG_CSRC_ROW = {"url": "//www.csrc.gov.cn/csrc/c101971/c123/content.shtml", "title": "示例行政处罚决定书",
                     "memo": "<p>公开列表摘要</p>", "contentHtml": "不得保存的上游正文",
                     "publishedTimeStr": "2026-01-02 09:20:21"}


class YushangChinaParseTests(TestCase):
    def test_selectors_are_unique_and_fixed(self):
        self.assertEqual(set(china.YUSHANG_CHANNELS), {"sina", "cninfo", "sse", "csrc", "nbs", "ndrc"})
        self.assertEqual(len({v["name"] for v in china.YUSHANG_CHANNELS.values()}), 6)
        for yushang_id, yushang_value in china.YUSHANG_CHANNELS.items():
            with self.subTest(yushang_id=yushang_id):
                self.assertEqual(set(yushang_value), {"name", "url", "poll_seconds"})
                self.assertGreaterEqual(yushang_value["poll_seconds"], 900)
                self.assertEqual(urlsplit(yushang_value["url"]).scheme, "https")
                self.assertEqual(urlsplit(china._yushang_request(yushang_id, date(2026, 1, 2))[0]).scheme, "https")
        with patch.object(china, "_yushang_fetch") as yushang_fetch:
            with self.assertRaises(china.YushangChannelError):
                china.yushang_collect_channel("https://example.test/")
            yushang_fetch.assert_not_called()

    def test_sina_keeps_original_article_and_true_create_time_and_short_excerpt(self):
        yushang_items = _yushang_json("sina", _yushang_sina([_YUSHANG_SINA_ROW, _YUSHANG_SINA_ROW]))
        self.assertEqual(len(yushang_items), 1)
        yushang_item = yushang_items[0]
        self.assertIsInstance(yushang_item, YushangRawItem)
        self.assertEqual(yushang_item.yushang_link, _YUSHANG_SINA_ROW["docurl"])
        self.assertEqual(yushang_item.yushang_title, "A股收盘")
        self.assertEqual(yushang_item.yushang_epoch, datetime(2026, 1, 2, 0, 30, tzinfo=timezone.utc))
        self.assertEqual(len(yushang_item.yushang_body), 120)
        self.assertTrue(yushang_item.yushang_body.startswith("简讯 & 信息"))
        self.assertIsNone(yushang_item.yushang_author)
        yushang_offset = dict(_YUSHANG_SINA_ROW, create_time="2026-01-02T08:30:00.1234+09:00")
        self.assertEqual(_yushang_json("sina", _yushang_sina([yushang_offset]))[0].yushang_epoch.isoformat(),
                         "2026-01-01T23:30:00.123400+00:00")

    def test_cninfo_uses_millisecond_date_source_form_and_discards_fulltext(self):
        yushang_item, = _yushang_json("cninfo", _yushang_cninfo([_YUSHANG_CNINFO_ROW]))
        self.assertEqual(yushang_item.yushang_link, "https://static.cninfo.com.cn/finalpage/2026-01-02/123456.PDF")
        self.assertEqual(yushang_item.yushang_title, "示例公司：示例公告")
        self.assertEqual(yushang_item.yushang_author, "000001")
        self.assertEqual(yushang_item.yushang_epoch.isoformat(), "2026-01-01T16:00:00+00:00")
        self.assertEqual(yushang_item.yushang_body, "")
        yushang_url, yushang_form = china._yushang_request("cninfo", date(2026, 1, 2))
        self.assertEqual(yushang_url, "https://www.cninfo.com.cn/new/hisAnnouncement/query")
        yushang_fields = parse_qs(yushang_form.decode("ascii"))
        self.assertEqual((yushang_fields["pageNum"], yushang_fields["pageSize"], yushang_fields["seDate"]),
                         (["1"], ["10"], ["2025-12-27~2026-01-02"]))

    def test_sse_dd_pairs_its_date_before_link_and_ignores_navigation(self):
        yushang_item, = china._yushang_parse_channel("sse", ("<dl><dd><a href='/disclosure/announcement/general/'>栏目</a>"
            "<span>2023-01-01</span></dd><dd><span>2026-01-01</span><a href='/disclosure/announcement/general/a/c/c_20260102_123.shtml'>"
            "<strong>上交所</strong>示例公告</a></dd></dl>").encode())
        self.assertEqual(yushang_item.yushang_title, "上交所示例公告")
        self.assertEqual(yushang_item.yushang_link, "https://www.sse.com.cn/disclosure/announcement/general/a/c/c_20260102_123.shtml")
        self.assertEqual(yushang_item.yushang_epoch.isoformat(), "2025-12-31T16:00:00+00:00")

    def test_csrc_protocol_relative_link_and_beijing_datetime(self):
        yushang_item, = _yushang_json("csrc", _yushang_csrc([_YUSHANG_CSRC_ROW]))
        self.assertEqual(yushang_item.yushang_link, "https://www.csrc.gov.cn/csrc/c101971/c123/content.shtml")
        self.assertEqual(yushang_item.yushang_body, "公开列表摘要")
        self.assertEqual(yushang_item.yushang_epoch.isoformat(), "2026-01-02T01:20:21+00:00")

    def test_nbs_deduplicates_three_responsive_copies_and_keeps_short_date(self):
        yushang_link = "./202601/t20260102_12345.html"
        yushang_item, = china._yushang_parse_channel("nbs", ("<ul><li>" + "".join(
            f"<a title='仅桌面提示' href='{yushang_link}'>示例统计数据</a>" for _ in range(3)) +
            "<span>2026-1-2</span></li></ul>").encode())
        self.assertEqual(yushang_item.yushang_title, "示例统计数据")
        self.assertEqual(yushang_item.yushang_link, "https://www.stats.gov.cn/sj/zxfb/202601/t20260102_12345.html")
        self.assertEqual(yushang_item.yushang_epoch.isoformat(), "2026-01-01T16:00:00+00:00")

    def test_ndrc_uses_list_publication_date_and_not_href_or_nested_explanation(self):
        yushang_item, = china._yushang_parse_channel("ndrc", ("<ul><li>"
            '<a target="_blank" href="./202601/t20260101_123.html">行业示例规范</a>'
            "<script>var a = '<span>2026/01/01</span>';</script>"
            '<div><ul><li><a href="../../jd/jd/202601/t20260103_124.html">相关解读</a>'
            "<span>2026/01/03</span></li></ul></div><span>2026/01/02</span></li></ul>").encode())
        self.assertEqual(yushang_item.yushang_title, "行业示例规范")
        self.assertEqual(yushang_item.yushang_link, "https://www.ndrc.gov.cn/xxgk/zcfb/ghxwj/202601/t20260101_123.html")
        self.assertEqual(yushang_item.yushang_epoch.isoformat(), "2026-01-01T16:00:00+00:00")

    def test_structural_failures_raise_instead_of_reporting_empty_success(self):
        for yushang_id, yushang_payload in (
            ("sina", _yushang_sina([_YUSHANG_SINA_ROW], 401)), ("sina", _yushang_sina([None])),
            ("sina", _yushang_sina([dict(_YUSHANG_SINA_ROW, docurl="")])),
            ("sina", _yushang_sina([dict(_YUSHANG_SINA_ROW, create_time="20260102")])),
            ("cninfo", _yushang_cninfo(None)), ("cninfo", {"totalAnnouncement": 0}),
            ("cninfo", _yushang_cninfo([dict(_YUSHANG_CNINFO_ROW, adjunctUrl="//evil.test/finalpage/2026-01-02/123456.PDF")])),
            ("cninfo", _yushang_cninfo([dict(_YUSHANG_CNINFO_ROW, announcementTime=1767283200)])),
            ("csrc", _yushang_csrc([_YUSHANG_CSRC_ROW], yushang_name="证监会要闻")),
            ("csrc", _yushang_csrc([dict(_YUSHANG_CSRC_ROW, publishedTimeStr="")])),
            ("csrc", _yushang_csrc([])), ("csrc", _yushang_csrc([dict(_YUSHANG_CSRC_ROW, url="http://www.csrc.gov.cn/a")])),
        ):
            with self.subTest(yushang_id=yushang_id, yushang_payload=yushang_payload):
                with self.assertRaises(china.YushangChannelError):
                    _yushang_json(yushang_id, yushang_payload)
        for yushang_data in (
            b"\xff\xff", b"<html>Unavailable</html>",
            b"<li><a href='./202601/t20260102_12345.html'>Example</a></li><li><span>2026-01-02</span></li>",
            b"<li><a href='./202601/t20260102_12345.html'>Example</a><span>2026-01-01</span><span>2026-01-02</span></li>",
            b"<li><a href='./202601/t20260102_12345.html'>Example</a><span>2026-02-30</span></li>",
        ):
            with self.assertRaises(china.YushangChannelError):
                china._yushang_parse_channel("nbs", yushang_data)

    def test_true_empty_explicit_payload_and_item_cap(self):
        self.assertEqual(_yushang_json("cninfo", _yushang_cninfo(None, 0)), [])
        self.assertEqual(_yushang_json("csrc", _yushang_csrc([], 0)), [])
        self.assertEqual(_yushang_json("sina", _yushang_sina([])), [])
        yushang_rows = [dict(_YUSHANG_CNINFO_ROW, adjunctUrl=f"finalpage/2026-01-02/{i}.PDF") for i in range(50)]
        self.assertEqual(len(_yushang_json("cninfo", _yushang_cninfo(yushang_rows, len(yushang_rows)))), 10)

    def test_metadata_never_infers_equity_or_tickers_from_a_language_or_unknown_host(self):
        yushang_name = china.YUSHANG_CHANNELS["sina"]["name"]
        yushang_url = _YUSHANG_SINA_ROW["docurl"]
        self.assertEqual(china.yushang_channel_meta(yushang_name, "欧盟会议签署议案", yushang_url)["markets"], [])
        yushang_meta = china.yushang_channel_meta(yushang_name, "港股随A股上涨", yushang_url)
        self.assertEqual(yushang_meta, {"markets": ["market.hk_equity", "market.cn_equity"],
                                       "sectors": [], "tickers": [], "event_type": "event.unclassified"})
        self.assertEqual(china.yushang_channel_meta(yushang_name, "A股", yushang_url + "?tracking=1"), {})
        self.assertEqual(china.yushang_channel_meta(yushang_name, "A股", "https://finance.sina.cn.evil.test/7x24/"), {})
        self.assertEqual(china.yushang_channel_meta("未登记来源", "A股", yushang_url), {})


class YushangChinaNetworkTests(TestCase):
    def _yushang_mock_connection(self, yushang_body=b"{}", yushang_status=200, yushang_type="application/json",
                                 yushang_encoding=None, yushang_length=2):
        yushang_connection = MagicMock()
        yushang_response = yushang_connection.getresponse.return_value.__enter__.return_value
        yushang_response.status = yushang_status
        yushang_response.headers = Message()
        yushang_response.headers["Content-Type"] = yushang_type
        if yushang_encoding:
            yushang_response.headers["Content-Encoding"] = yushang_encoding
        yushang_response.length = yushang_length
        yushang_response.read1.side_effect = [yushang_body, b""]
        return yushang_connection, yushang_response

    def test_network_posts_only_cninfo_form_without_auth(self):
        yushang_connection, _ = self._yushang_mock_connection()
        with patch.object(china.http.client, "HTTPSConnection", return_value=yushang_connection) as yushang_ctor:
            self.assertEqual(china._yushang_fetch("cninfo"), b"{}")
            yushang_ctor.assert_called_once_with("www.cninfo.com.cn", timeout=10)
        yushang_call = yushang_connection.request.call_args
        self.assertEqual(yushang_call.args, ("POST", "/new/hisAnnouncement/query"))
        self.assertIn(b"pageSize=10", yushang_call.kwargs["body"])
        self.assertEqual(set(yushang_call.kwargs["headers"]), {"User-Agent", "Accept", "Accept-Encoding", "Connection", "Content-Type"})
        yushang_connection.close.assert_called_once()

    def test_network_refuses_redirect_rate_limit_wrong_type_and_overflow(self):
        for yushang_fields in ({"yushang_status": 302}, {"yushang_status": 403}, {"yushang_status": 429},
                               {"yushang_type": "text/html"}, {"yushang_encoding": "gzip"},
                               {"yushang_length": 10**8}, {"yushang_length": 10, "yushang_body": b"ab"},
                               {"yushang_length": None, "yushang_body": b"x" * (256 * 1024 + 1)}):
            with self.subTest(yushang_fields=list(yushang_fields)):
                yushang_connection, _ = self._yushang_mock_connection(**yushang_fields)
                with patch.object(china.http.client, "HTTPSConnection", return_value=yushang_connection) as yushang_ctor:
                    with self.assertRaises(china.YushangChannelError):
                        china._yushang_fetch("sina")
                yushang_ctor.assert_called_once()
                yushang_connection.request.assert_called_once()
                yushang_connection.close.assert_called_once()

    def test_timeout_propagates_and_connection_closes(self):
        yushang_connection, _ = self._yushang_mock_connection()
        yushang_connection.request.side_effect = TimeoutError("synthetic timeout")
        with patch.object(china.http.client, "HTTPSConnection", return_value=yushang_connection):
            with self.assertRaisesRegex(china.YushangChannelError, "TimeoutError"):
                china.yushang_collect_channel("nbs")
        yushang_connection.close.assert_called_once()

"""Offline tests for the market dispatcher. All HTTP calls are mocked."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.message import Message
from io import BytesIO
import json
from threading import Event
import time
from unittest import TestCase, mock
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit

import yushang_markets as yushang_m
from yushang_markets import YUSHANG_MARKET_PATHS, yushang_market_request as yushang_get

_YUSHANG_NOW = datetime(2026, 12, 11, 2, 0, tzinfo=timezone.utc)


def _yushang_json(yushang_obj):
    return json.dumps(yushang_obj, ensure_ascii=False).encode("utf-8")


def _yushang_quote(yushang_sym="sh600519", yushang_when="20261211095925", yushang_code="600519", yushang_price="1542"):
    yushang_parts = [""] * 74
    for yushang_idx, yushang_v in {1: "贵州茅台", 2: yushang_code, 3: yushang_price, 4: "1525.52", 5: "1538.68",
                                 30: yushang_when, 32: "1.08", 33: "1550", 34: "1510.60", 73: "1250081601"}.items():
        yushang_parts[yushang_idx] = yushang_v
    return f'v_{yushang_sym}="' + "~".join(yushang_parts) + '";\n'


def _yushang_quote_with_limits(yushang_sym="sh600567", yushang_overrides=None):
    # Public Dec 18 quote shape and prices of a Shanghai low-priced limit-down trade.
    # Move only the clock to the fixture session. No online calls in tests.
    yushang_parts = [""] * 88
    for yushang_idx, yushang_v in {0: "51" if yushang_sym.startswith("sz") else "1", 1: "示例股份", 2: yushang_sym[2:],
                                 3: "0.86", 4: "0.95", 5: "0.90", 6: "4084710", 30: "20261211095925",
                                 32: "-9.47", 33: "0.94", 34: "0.86", 46: "0.38", 47: "1.05", 48: "0.86",
                                 49: "1.55", 50: "-314273", 82: "CNY", **(yushang_overrides or {})}.items():
        yushang_parts[yushang_idx] = yushang_v
    return f'v_{yushang_sym}="' + "~".join(yushang_parts) + '";\n'


def _yushang_fin(yushang_end, yushang_type, yushang_rev, yushang_notice=None):
    return {"SECUCODE": "600519.SH", "SECURITY_NAME_ABBR": "贵州茅台", "REPORT_DATE": yushang_end,
            "REPORT_TYPE": yushang_type, "NOTICE_DATE": yushang_notice, "TOTALOPERATEREVE": yushang_rev,
            "JYXJLYYSR": 0.5, "XSMLL": "NaN", "PARENTNETPROFIT": 10}


class YushangMarketTests(TestCase):
    def setUp(self):
        with yushang_m._YUSHANG_CACHE_LOCK:
            yushang_m._YUSHANG_CACHE.clear()
        yushang_m._YUSHANG_HOST_NEXT.clear()
        yushang_m._YUSHANG_HOST_BLOCKED.clear()
        yushang_clock_patch = mock.patch.object(yushang_m, "_yushang_now", return_value=_YUSHANG_NOW)
        yushang_opener_patch = mock.patch.object(yushang_m, "build_opener")
        self.yushang_clock = yushang_clock_patch.start()
        self.addCleanup(yushang_clock_patch.stop)
        self.yushang_open = yushang_opener_patch.start()
        self.addCleanup(yushang_opener_patch.stop)
        self.yushang_open.return_value.open.side_effect = AssertionError("offline tests must not open HTTP")

    def test_yushang_paths_are_exact_and_other_routes_are_ignored(self):
        self.assertEqual(YUSHANG_MARKET_PATHS, {
            "/v1/quotes", "/v1/stocks/kline", "/v1/company-profile", "/v1/research/reports", "/v1/market/breadth",
            "/v1/astock/zt", "/v1/astock/zb", "/v1/astock/ladder", "/v1/astock/lhb", "/v1/astock/auction",
        })
        for yushang_invalid in ('/v1/astock/zt/', '/v1/astock/foo', '/v1/astock/auction/x'):
            self.assertIsNone(yushang_get(yushang_invalid, ''))
        for yushang_path in ("/v1/quotes/", "/v1/quotes/stream", "/v1/news", "/v1/entities", "/v1/entities/600519", "/v1/entities/600519/reports"):
            with self.subTest(yushang_path=yushang_path):
                self.assertIsNone(yushang_get(yushang_path, "%invalid"))
        self.yushang_open.assert_not_called()

    def test_yushang_rejects_malformed_queries_before_any_get(self):
        for yushang_path, yushang_query in (
            ("/v1/quotes", "symbols=sh600519&url=https%3A%2F%2Fexample.org"),
            ("/v1/quotes", "symbols=sh600519&symbols=sh600519"), ("/v1/quotes", "symbols=sh600519,"),
            ("/v1/quotes", "symbols=sh600519%0Aother"), ("/v1/quotes", "symbols=%GG"),
            ("/v1/quotes", "symbols=%FF"), ("/v1/quotes", "symbols=600519" + ",600519" * 50),
            ("/v1/stocks/kline", "codes=600519&period=7m&days=1"), ("/v1/stocks/kline", "codes=600519&days=0"),
            ("/v1/stocks/kline", "codes=600519&period=5m&days=321"),
            ("/v1/stocks/kline", "codes=600519&days=641"), ("/v1/stocks/kline", "codes=hk00700"),
            ("/v1/company-profile", "name=a%2F&"), ("/v1/company-profile", "name=茅台&ticker=600519"),
            ("/v1/company-profile", "ticker=600519.SZ"), ("/v1/company-profile", "ticker=sh000001"),
            ("/v1/entities/bad/fundamentals", ""), ("/v1/entities/600519/financials", "extra=1"),
            ("/v1/research/reports", "ticker=600519&limit=21"),
        ):
            with self.subTest(yushang_path=yushang_path, yushang_query=yushang_query), self.assertRaises(ValueError):
                yushang_get(yushang_path, yushang_query)
        self.yushang_open.assert_not_called()

    def test_yushang_quote_time_is_not_fetch_time_and_is_rechecked_on_cache_hit(self):
        with mock.patch.object(yushang_m, "_yushang_transfer", return_value=_yushang_quote().encode("gb18030")) as yushang_fetch:
            yushang_first = yushang_get("/v1/quotes", "symbols=600519")
            yushang_row = yushang_first["quotes"][0]
            self.assertEqual(yushang_row["quote_time"], "2026-12-11T01:59:25Z")
            self.assertEqual(yushang_row["updated_at"], "2026-12-11T02:00:00Z")
            self.assertFalse(yushang_row["stale"])
            yushang_row["price"] = 999
            self.yushang_clock.return_value = _YUSHANG_NOW + timedelta(minutes=3)
            yushang_cache = yushang_get("/v1/quotes", "symbols=600519.SH")
            self.assertEqual(yushang_cache["quotes"][0]["price"], 1542)
            self.assertEqual(yushang_cache["quotes"][0]["updated_at"], "2026-12-11T02:00:00Z")
            self.assertTrue(yushang_cache["quotes"][0]["stale"])
            yushang_fetch.assert_called_once()

    def test_yushang_native_limits_for_fresh_sh_sz_stocks_preserve_wire_ticks(self):
        yushang_body = _yushang_quote_with_limits() + _yushang_quote_with_limits("sz300750", {
            3: "205.30", 4: "206.73", 5: "209.00", 33: "210.83", 34: "205.25", 47: "248.08", 48: "165.38",
        }) + _yushang_quote_with_limits("sz000926", {4: "0.96", 47: "1.06"})
        with mock.patch.object(yushang_m, "_yushang_transfer", return_value=yushang_body.encode("gb18030")) as yushang_fetch:
            yushang_rows = yushang_get("/v1/quotes", "symbols=600567,300750,000926")["quotes"]
            self.assertEqual([(r["symbol"], r["limit_up"], r["limit_down"]) for r in yushang_rows], [
                ("sh600567", 1.05, 0.86), ("sz300750", 248.08, 165.38), ("sz000926", 1.06, 0.86),
            ])
            self.assertEqual(yushang_rows[0]["price"], yushang_rows[0]["limit_down"])
            yushang_rows[0]["limit_down"] = -1
            yushang_again = yushang_get("/v1/quotes", "symbols=600567,300750,000926")["quotes"][0]
            self.assertEqual(yushang_again["limit_down"], 0.86)
            yushang_fetch.assert_called_once()

    def test_yushang_invalid_or_unverified_limit_pair_omits_both_without_losing_quote(self):
        for yushang_overrides in (
            {47: ""}, {48: "0.00"}, {47: "-1", 48: "-1"}, {48: "NaN"}, {48: "8.6e-1"},
            {47: "0.86", 48: "1.05"}, {46: "1.05", 47: "0.86", 48: "1.55"},
            {47: "1.051"}, {48: "0.87"}, {33: "1.06"}, {34: "0.85"}, {5: "1.07"}, {4: "1.06"},
            {47: "2.00", 48: "0.01"}, {47: "1.25", 48: "0.65"}, {47: "10000000", 48: "0.01"},
            {0: "51"}, {82: "HKD"}, {82: ""}, {1: "N示例股份"}, {1: "C示例股份"}, {6: "0"},
        ):
            with self.subTest(yushang_overrides=yushang_overrides):
                with yushang_m._YUSHANG_CACHE_LOCK:
                    yushang_m._YUSHANG_CACHE.clear()
                with mock.patch.object(yushang_m, "_yushang_transfer", return_value=
                                       _yushang_quote_with_limits(yushang_overrides=yushang_overrides).encode("gb18030")):
                    yushang_row = yushang_get("/v1/quotes", "symbols=600567")["quotes"][0]
                self.assertEqual(yushang_row["price"], 0.86)
                self.assertNotIn("limit_up", yushang_row)
                self.assertNotIn("limit_down", yushang_row)

    def test_yushang_limit_fields_never_leave_non_equity_foreign_bj_or_ambiguous_quote(self):
        yushang_body = ''.join([_yushang_quote(), _yushang_quote_with_limits("sh000001"), _yushang_quote_with_limits("sh510300"),
                               _yushang_quote_with_limits("bj920097"), _yushang_quote_with_limits("hk00700", {30: "2026/12/11 09:59:25"}),
                               _yushang_quote_with_limits("usAAPL", {2: "AAPL", 30: "2026-12-10 16:00:00"}),
                               _yushang_quote_with_limits(), 'v_sh600567="duplicate-short-row";\n'])
        with mock.patch.object(yushang_m, "_yushang_transfer", return_value=yushang_body.encode("gb18030")):
            yushang_out = yushang_get("/v1/quotes", "symbols=600519,sh000001,sh510300,bj920097,hk00700,usAAPL,600567")
        self.assertEqual(yushang_out["missing"], [])
        self.assertEqual(len(yushang_out["quotes"]), 7)
        for yushang_row in yushang_out["quotes"]:
            self.assertNotIn("limit_up", yushang_row)
            self.assertNotIn("limit_down", yushang_row)

    def test_yushang_limit_fields_expire_on_cache_hit_and_do_not_extend_to_close_purpose(self):
        with mock.patch.object(yushang_m, "_yushang_transfer", return_value=
                               _yushang_quote_with_limits().encode("gb18030")) as yushang_fetch:
            yushang_first = yushang_get("/v1/quotes", "symbols=600567")["quotes"][0]
            self.assertEqual(yushang_first["limit_down"], 0.86)
            self.yushang_clock.return_value = _YUSHANG_NOW + timedelta(minutes=3)
            yushang_recheck = yushang_get("/v1/quotes", "symbols=600567")["quotes"][0]
            self.assertTrue(yushang_recheck["stale"])
            self.assertEqual(yushang_recheck["quote_time"], yushang_first["quote_time"])
            self.assertNotIn("limit_up", yushang_recheck)
            self.assertNotIn("limit_down", yushang_recheck)
            yushang_fetch.assert_called_once()
            self.yushang_clock.return_value = _YUSHANG_NOW
            yushang_close = yushang_m._yushang_quotes(("sh600567",), time.monotonic() + 5, yushang_close=True)["sh600567"]
            self.assertNotIn("limit_up", yushang_close)
            self.assertNotIn("limit_down", yushang_close)

    def test_yushang_stock_limit_fields_absent_for_stale_unknown_or_future_source_clocks(self):
        for yushang_stamp in ("20261210161500", "20261211100001", "", "20261211093525"):
            with self.subTest(yushang_stamp=yushang_stamp):
                with yushang_m._YUSHANG_CACHE_LOCK:
                    yushang_m._YUSHANG_CACHE.clear()
                with mock.patch.object(yushang_m, "_yushang_transfer", return_value=
                                       _yushang_quote_with_limits(yushang_overrides={30: yushang_stamp}).encode("gb18030")):
                    yushang_row = yushang_get("/v1/quotes", "symbols=600567")["quotes"][0]
                self.assertTrue(yushang_row["stale"])
                self.assertNotIn("limit_down", yushang_row)

    def test_yushang_old_unknown_future_or_wrong_symbol_are_never_fresh(self):
        yushang_body = "".join((_yushang_quote(yushang_when="20261210161500"),
                                _yushang_quote("sz300750", "", "300750"),
                                _yushang_quote("sz002594", "20261211100001", "002594"),
                                _yushang_quote("sz000001", "20261211100000", "999999")))
        with mock.patch.object(yushang_m, "_yushang_transfer", return_value=yushang_body.encode("gb18030")):
            yushang_out = yushang_get("/v1/quotes", "symbols=600519,300750,002594,000001")
        self.assertTrue(yushang_out["stale"])
        self.assertEqual(yushang_out["missing"], ["sz000001"])
        self.assertEqual([r["quote_time"] for r in yushang_out["quotes"]], ["2026-12-10T08:15:00Z", None, None])
        self.assertTrue(all(r["stale"] for r in yushang_out["quotes"]))

    def test_yushang_cn_off_hours_and_foreign_time_handling(self):
        self.yushang_clock.return_value = datetime(2026, 12, 11, 3, 31, tzinfo=timezone.utc)
        yushang_body = "".join((_yushang_quote(yushang_when="20261211113000"),
                                _yushang_quote("hkHSI", "2026/12/11 11:30:00", "HSI")))
        with mock.patch.object(yushang_m, "_yushang_transfer", return_value=yushang_body.encode("gb18030")):
            yushang_out = yushang_get("/v1/quotes", "symbols=sh600519,hkHSI")
        self.assertEqual([r["quote_time"] for r in yushang_out["quotes"]], ["2026-12-11T03:30:00Z"] * 2)
        self.assertTrue(all(r["stale"] for r in yushang_out["quotes"]))

    def test_yushang_quote_and_company_lookup_use_shared_legacy_decoder(self):
        with mock.patch.object(yushang_m, "_yushang_transfer", return_value=b"wire payload"), mock.patch.object(
            yushang_m, "yushang_decode_legacy", side_effect=[_yushang_quote(), 'v_hint="sh~600519~贵州茅台~gzmt~GP-A"',
                                                           LookupError("codec unavailable")],
        ) as yushang_decode:
            self.assertEqual(yushang_get("/v1/quotes", "symbols=600519")["quotes"][0]["name"], "贵州茅台")
            self.assertEqual(yushang_m._yushang_resolve_name("贵州茅台", time.monotonic() + 10), "sh600519")
            with self.assertRaisesRegex(RuntimeError, "encoding error"):
                yushang_get("/v1/quotes", "symbols=300750")
        self.assertEqual(yushang_decode.call_args_list, [mock.call(b"wire payload", "gb18030")] * 3)

    def test_yushang_quote_failure_is_runtime_error_and_not_cached(self):
        with mock.patch.object(yushang_m, "_yushang_transfer", side_effect=[b"<html>", _yushang_quote().encode("gb18030")]) as yushang_fetch:
            with self.assertRaisesRegex(RuntimeError, "no valid requested quote"):
                yushang_get("/v1/quotes", "symbols=600519")
            self.assertEqual(yushang_get("/v1/quotes", "symbols=600519")["quotes"][0]["price"], 1542)
            self.assertEqual(yushang_fetch.call_count, 2)

    def test_yushang_index_alias_and_adjustment_per_series(self):
        def yushang_fetch(yushang_url, yushang_deadline):
            yushang_s = parse_qs(urlsplit(yushang_url).query)["param"][0].split(",")[0]
            return _yushang_json({"code": 0, "data": {yushang_s: {
                ("day" if yushang_s == "sh000001" else "qfqday"): [
                    ["2026-12-11", "21", "22", "23", "20", "12.53"], ["2026-12-10", "20", "21", "22", "19", "15"],
                ]}}})
        with mock.patch.object(yushang_m, "_yushang_transfer", side_effect=yushang_fetch):
            yushang_out = yushang_get("/v1/stocks/kline", "codes=sh000001,000001&days=1")
        self.assertEqual(yushang_out["bars"]["sh000001"]["adjustment"], "none")
        self.assertEqual(yushang_out["bars"]["000001"]["symbol"], "sz000001")
        self.assertEqual(yushang_out["bars"]["000001"]["adjustment"], "qfq")
        self.assertEqual(yushang_out["bars"]["000001"]["bars"], [
            {"ts": "2026-12-11", "open": 21.0, "close": 22.0, "high": 23.0, "low": 20.0, "volume": 1253, "amount": None},
        ])
        self.assertIsNone(yushang_out["quote_time"])
        self.assertTrue(yushang_out["bars"]["000001"]["last_bar_may_be_incomplete"])

    def test_yushang_cached_intraday_daily_bar_never_becomes_a_confirmed_close(self):
        self.yushang_clock.return_value = datetime(2026, 12, 11, 6, 59, tzinfo=timezone.utc)
        yushang_payload = {"code": 0, "data": {"sh600519": {"qfqday": [["2026-12-11", 20, 20, 20, 20, 1]]}}}
        with mock.patch.object(yushang_m, "_yushang_transfer", return_value=_yushang_json(yushang_payload)) as yushang_fetch:
            yushang_open = yushang_get("/v1/stocks/kline", "codes=600519&days=1")["bars"]["600519"]
            self.yushang_clock.return_value = datetime(2026, 12, 11, 7, 6, tzinfo=timezone.utc)
            yushang_closed = yushang_get("/v1/stocks/kline", "codes=600519&days=1")["bars"]["600519"]
        self.assertTrue(yushang_open["last_bar_may_be_incomplete"])
        self.assertFalse(yushang_open["stale"])
        self.assertTrue(yushang_closed["last_bar_may_be_incomplete"])
        self.assertTrue(yushang_closed["stale"])
        self.assertEqual(yushang_open["updated_at"], yushang_closed["updated_at"])
        yushang_fetch.assert_called_once()

    def test_yushang_partial_minute_failure_does_not_fall_back_to_daily(self):
        def yushang_fetch(yushang_url, yushang_deadline):
            self.assertEqual(urlsplit(yushang_url).hostname, "ifzq.gtimg.cn")
            yushang_s = parse_qs(urlsplit(yushang_url).query)["param"][0].split(",")[0]
            yushang_inventory = {"day": [["2026-12-11", 2, 2, 2, 2, 1]]} if yushang_s == "sz300750" else {
                "m5": [["202612111005", 20, 20, 20, 20, 1], ["202612110955", 20, 20, 20, 20, 1],
                       ["202612111000", 20, 20, 20, 20, 1]],
            }
            return _yushang_json({"code": 0, "data": {yushang_s: yushang_inventory}})
        with mock.patch.object(yushang_m, "_yushang_transfer", side_effect=yushang_fetch):
            yushang_out = yushang_get("/v1/stocks/kline", "codes=600519,300750&period=5m&days=2")
            with self.assertRaisesRegex(RuntimeError, "requested K-line period"):
                yushang_get("/v1/stocks/kline", "codes=300750&period=5m&days=2")
        self.assertEqual(yushang_out["quote_time"], "2026-12-11T02:00:00Z")
        self.assertEqual(len(yushang_out["bars"]["600519"]["bars"]), 2)
        self.assertFalse(yushang_out["bars"]["600519"]["stale"])
        self.assertEqual(yushang_out["bars"]["300750"]["bars"], [])
        self.assertTrue(yushang_out["stale"])

    def test_yushang_profile_resolves_only_exact_unique_name_and_verified_row(self):
        yushang_profile = {"jbzl": [{"SECUCODE": "600519.SH", "SECURITY_NAME_ABBR": "贵州茅台", "ORG_NAME": "贵州茅台酒股份有限公司"}],
                           "fxxg": [{"SECUCODE": "600519.SH", "FOUND_DATE": "1999-11-20", "LISTING_DATE": "2001-08-27"}]}
        with mock.patch.object(yushang_m, "_yushang_transfer", side_effect=[
            b'v_hint="sh~600519~\\u8d35\\u5dde\\u8305\\u53f0~gzmt~GP-A"', _yushang_json(yushang_profile),
            b'v_hint="sh~600519~\\u8d35\\u5dde\\u8305\\u53f0~gzmt~GP-A"',
        ]) as yushang_fetch:
            yushang_out = yushang_get("/v1/company-profile", urlencode({"name": "贵州茅台"}))
            self.assertEqual(yushang_out["listing_date"], "2001-08-27")
            self.assertIsNone(yushang_out["quote_time"])
            self.assertEqual(yushang_get("/v1/company-profile", "ticker=600519"), yushang_out)
            with self.assertRaisesRegex(RuntimeError, "no unique exact"):
                yushang_get("/v1/company-profile", urlencode({"name": "茅台"}))
            self.assertEqual(yushang_fetch.call_count, 3)

    def test_yushang_fundamentals_units_ttm_and_partial_failure(self):
        def yushang_fetch(yushang_url, yushang_deadline):
            yushang_query = parse_qs(urlsplit(yushang_url).query)
            yushang_kind = yushang_query["reportName"][0]
            if yushang_kind == "RPT_F10_FINANCE_MAINFINADATA":
                yushang_data = [_yushang_fin("2026-09-30", "三季报", 130), _yushang_fin("2025-12-31", "年报", 150),
                                _yushang_fin("2025-09-30", "三季报", 100), _yushang_fin("2026-12-31", "年报", 999)]
            elif yushang_kind == "RPT_F10_FN_MAINOP":
                yushang_data = [{"SECUCODE": "600519.SH", "REPORT_DATE": "2025-12-31", "REPORT_NAME": "2025年报", "MAINOP_TYPE": "2",
                                 "ITEM_NAME": "酒", "MAIN_BUSINESS_INCOME": 20, "MBI_RATIO": 0.5, "GROSS_RPOFIT_RATIO": 0.23}]
            else:
                raise RuntimeError("mock upstream quota exceeded")
            return _yushang_json({"success": True, "result": {"data": yushang_data}})
        with mock.patch.object(yushang_m, "_yushang_transfer", side_effect=yushang_fetch):
            yushang_data = yushang_get("/v1/entities/600519/fundamentals", "")
        self.assertEqual(yushang_data["data_as_of"], "2026-09-30")
        self.assertEqual(yushang_data["ttm"]["revenue"], 180)
        self.assertIsNone(yushang_data["ttm"]["deduct_profit"])
        self.assertEqual(yushang_data["periods"][0]["ocf_to_revenue"], 50)
        self.assertIsNone(yushang_data["periods"][0]["gross_margin"])
        self.assertEqual(yushang_data["segments"]["by_product"][0]["share"], 50)
        self.assertIsNone(yushang_data["unlocks"])
        self.assertEqual(yushang_data["unavailable"], {"unlocks": "mock upstream quota exceeded"})

    def test_yushang_dividends_per_share_is_not_per_ten_shares(self):
        yushang_div = {"SECUCODE": "600519.SH", "PRETAX_BONUS_RMB": 256, "EX_DIVIDEND_DATE": "2026-12-18"}
        yushang_rows = [[_yushang_fin("2025-12-31", "年报", 150)], [yushang_div]]
        with mock.patch.object(yushang_m, "_yushang_transfer", side_effect=[
            _yushang_json({"success": True, "result": {"data": r}}) for r in yushang_rows
        ]):
            yushang_out = yushang_get("/v1/entities/600519/financials", "")
        self.assertEqual(yushang_out["dividends"][0]["per_share"], 25.6)
        self.assertEqual(yushang_out["dividends"][0]["ex_date"], "2026-12-18")

    def test_yushang_reports_are_public_metadata_only(self):
        with mock.patch.object(yushang_m, "_yushang_transfer", return_value=_yushang_json({"hits": 1, "data": [{
            "stockCode": "600519", "title": "测试研报", "publishDate": "2026-11-19 00:00:00.000", "infoCode": "AP202611191831864270",
            "orgSName": "示例券商", "url": "https://other.invalid", "content": "not copied", "emRatingName": "买入",
        }]})) as yushang_fetch:
            yushang_out = yushang_get("/v1/research/reports", "ticker=600519&limit=1")
        self.assertEqual(yushang_out["items"][0], {"id": "AP202611191831864270", "title": "测试研报",
                         "published_date": "2026-11-19", "institution": "示例券商", "rating": "买入",
                         "url": "https://data.eastmoney.com/report/info/AP202611191831864270.html"})
        self.assertEqual(yushang_fetch.call_count, 1)
        self.assertEqual(urlsplit(yushang_fetch.call_args.args[0]).hostname, "reportapi.eastmoney.com")

    def test_yushang_duplicate_inflight_requests_share_one_lookup(self):
        yushang_started, yushang_release = Event(), Event()

        def yushang_fetch(yushang_url, yushang_deadline):
            yushang_started.set()
            if not yushang_release.wait(timeout=2):
                raise AssertionError("test did not release fake source")
            return _yushang_quote().encode("gb18030")

        with mock.patch.object(yushang_m, "_yushang_transfer", side_effect=yushang_fetch) as yushang_transfer:
            with ThreadPoolExecutor(max_workers=2) as yushang_pool:
                yushang_a = yushang_pool.submit(yushang_get, "/v1/quotes", "symbols=sh600519")
                try:
                    self.assertTrue(yushang_started.wait(timeout=2))
                    yushang_b = yushang_pool.submit(yushang_get, "/v1/quotes", "symbols=600519")
                finally:
                    yushang_release.set()
                self.assertEqual(yushang_a.result(timeout=3), yushang_b.result(timeout=3))
        self.assertEqual(yushang_transfer.call_count, 1)

    def test_yushang_network_retry_is_bounded_and_rate_limits_stop_requests(self):
        yushang_url = "https://qt.gtimg.cn/q=sh600519"
        yushang_client = self.yushang_open.return_value.open
        yushang_h = Message()
        yushang_h["Retry-After"] = "42"
        with mock.patch.dict(yushang_m._YUSHANG_GAPS, {"qt.gtimg.cn": 0}):
            yushang_client.side_effect = [TimeoutError("mock"), TimeoutError("mock")]
            with self.assertRaisesRegex(RuntimeError, "TimeoutError"):
                yushang_m._yushang_transfer(yushang_url, time.monotonic() + 10)
            self.assertEqual(yushang_client.call_count, 2)
            yushang_client.side_effect = HTTPError(yushang_url, 429, "rate limit", yushang_h, BytesIO())
            with self.assertRaisesRegex(RuntimeError, "HTTP 429"):
                yushang_m._yushang_transfer(yushang_url, time.monotonic() + 10)
            self.assertGreater(yushang_m._YUSHANG_HOST_BLOCKED["qt.gtimg.cn"] - time.monotonic(), 40)
            with self.assertRaisesRegex(RuntimeError, "cooldown"):
                yushang_m._yushang_transfer(yushang_url, time.monotonic() + 10)
            self.assertEqual(yushang_client.call_count, 3)

    def test_yushang_upstream_address_must_match_a_fixed_https_endpoint(self):
        for yushang_url in ("https://qt.gtimg.cn/private", "http://qt.gtimg.cn/q=sh600519",
                            "https://qt.gtimg.cn/q=sh600519#hidden", "https://other.invalid/",
                            "https://ifzq.gtimg.cn:444/appstock/app/kline/mkline?param=sh600519"):
            with self.subTest(yushang_url=yushang_url), self.assertRaisesRegex(RuntimeError, "not allowlisted"):
                yushang_m._yushang_transfer(yushang_url, time.monotonic() + 10)
        self.yushang_open.assert_not_called()

    def test_yushang_redirects_never_make_a_second_request(self):
        yushang_url = "https://qt.gtimg.cn/q=sh600519"
        yushang_h = Message()
        yushang_h["Location"] = "https://other.invalid/private"
        yushang_client = self.yushang_open.return_value.open
        yushang_client.side_effect = HTTPError(yushang_url, 302, "redirect", yushang_h, BytesIO())
        with self.assertRaisesRegex(RuntimeError, "HTTP 302"):
            yushang_m._yushang_transfer(yushang_url, time.monotonic() + 10)
        self.assertEqual(yushang_client.call_count, 1)
        self.assertIsNone(yushang_m._YushangNoRedirect().redirect_request(None, None, 302, None, None, "https://other.invalid"))

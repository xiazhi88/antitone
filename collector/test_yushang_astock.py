"""Deterministic tests; anonymous web config and JSON shapes are fixture-only here."""
from datetime import datetime, timezone
import time
from unittest import TestCase, mock
from urllib.parse import parse_qs, urlsplit

import yushang_astock as yushang_a
import yushang_markets as yushang_m

_YUSHANG_ZT = "/v1/astock/zt"
_YUSHANG_ZB = "/v1/astock/zb"
_YUSHANG_LADDER = "/v1/astock/ladder"
_YUSHANG_LHB = "/v1/astock/lhb"
_YUSHANG_FRI = "2026-12-11"
_YUSHANG_FRI_UTC = datetime(2026, 12, 11, 2, tzinfo=timezone.utc)
_YUSHANG_MON_PRE = datetime(2026, 12, 13, 22, 40, tzinfo=timezone.utc)
_YUSHANG_PUBLIC_FIXTURE = b'var a="00000000000000000000000000000000",n="wz.ztzt",r={ztgc:{url:"getTopicZTPool"'


def _yushang_topic(yushang_query_date=20261211, yushang_rows=(), yushang_total=None):
    return {"rc": 0, "data": {"qdate": yushang_query_date, "pool": list(yushang_rows),
                              "tc": len(yushang_rows) if yushang_total is None else yushang_total}}


def _yushang_zt(yushang_code="000721", yushang_name="西安饮食", **yushang_patch):
    return {"c": yushang_code, "n": yushang_name, "p": 9140, "zdp": 9.9879655838, "hybk": "酒店餐饮",
            "lbc": 5, "fbt": 92500, "lbt": 93518, "fund": 371787780, "zbc": 0,
            "zttj": {"days": 8, "ct": 6}, **yushang_patch}


def _yushang_bill_row(yushang_code="000530", yushang_name="冰山冷热", **yushang_patch):
    return {"TRADE_DATE": "2026-12-11 00:00:00", "SECURITY_CODE": yushang_code, "SECURITY_NAME_ABBR": yushang_name,
            "CLOSE_PRICE": 12.89, "CHANGE_RATE": 9.9829, "BILLBOARD_NET_AMT": 283216732.4,
            "BILLBOARD_BUY_AMT": 604276275.33, "BILLBOARD_SELL_AMT": 321059542.93,
            "EXPLANATION": "连续三个交易日内，涨幅偏离值累计达到20%的证券", "TRADE_ID": 100462763,
            **yushang_patch}


def _yushang_bill(yushang_rows, yushang_total=None):
    return {"success": True, "code": 0, "result": {
        "pages": 1, "count": len(yushang_rows) if yushang_total is None else yushang_total, "data": yushang_rows,
    }}


class YushangAstockTests(TestCase):
    def setUp(self):
        with yushang_m._YUSHANG_CACHE_LOCK:
            yushang_m._YUSHANG_CACHE.clear()
        for yushang_name, yushang_value, yushang_attr in (
            ("_yushang_now", _YUSHANG_FRI_UTC, "yushang_clock"),
            ("_yushang_transfer", _YUSHANG_PUBLIC_FIXTURE, "yushang_transfer"),
            ("_yushang_json", {}, "yushang_json"),
        ):
            yushang_ctx = mock.patch.object(yushang_m, yushang_name, return_value=yushang_value)
            setattr(self, yushang_attr, yushang_ctx.start())
            self.addCleanup(yushang_ctx.stop)

    def yushang_request(self, yushang_path=_YUSHANG_ZT, yushang_query=""):
        return yushang_a.yushang_astock_request(yushang_path, yushang_query, time.monotonic() + 16)

    def yushang_wire_queries(self):
        return [parse_qs(urlsplit(yushang_call.args[0]).query) for yushang_call in self.yushang_json.call_args_list]

    def test_yushang_input_errors_have_no_network(self):
        for yushang_query in ("x=1", "date=", "date=2026-2-1", "date=2026-02-29", "date=20261211", "date=2026-12-12",
                              "date=2026-12-11&date=2026-12-10", "date=%GG", "date=%80", "?date=2026-12-11"):
            with self.subTest(yushang_query=yushang_query), self.assertRaises(ValueError):
                self.yushang_request(yushang_query=yushang_query)
        with self.assertRaises(ValueError):
            self.yushang_request("/v1/astock/auction")
        with self.assertRaisesRegex(RuntimeError, "budget"):
            yushang_a.yushang_astock_request(_YUSHANG_ZT, "", time.monotonic() - 1)
        self.yushang_json.assert_not_called()
        self.yushang_transfer.assert_not_called()

    def test_yushang_zt_normalizes_amounts_and_groups_only_two_plus(self):
        self.yushang_json.return_value = _yushang_topic(yushang_rows=(
            _yushang_zt("688798", "艾为电子", lbc=1, fund=None, p=61234, fbt=0),
            _yushang_zt("600530", "双板示例", lbc=2, fund=120000000),
            _yushang_zt(),
            _yushang_zt("002017", "东信和平", lbc=5, fund=50, zbc=None),
        ))
        yushang_out = self.yushang_request()
        self.assertEqual((yushang_out["total"], yushang_out["markets"], yushang_out["trade_date"]), (4, ["sh", "sz"], _YUSHANG_FRI))
        self.assertEqual(yushang_out["updated_at"], "2026-12-11T02:00:00Z")
        self.assertFalse(yushang_out["partial"])
        self.assertFalse(yushang_out["stale"])
        self.assertEqual([(g["lbc"], g["count"]) for g in yushang_out["ladder"]], [(5, 2), (2, 1)])
        yushang_row = yushang_out["pool"][0]
        self.assertEqual((yushang_row["code"], yushang_row["price"], yushang_row["pct"], yushang_row["fund"],
                          yushang_row["fbt"], yushang_row["zbc"]), ("000721", 9.14, 9.988, 3.7178778, "092500", 0))
        self.assertIsNone(yushang_row["reason"])
        self.assertEqual(yushang_out["pool"][-1]["price"], 61.234)
        self.assertIsNone(yushang_out["pool"][-1]["fbt"])
        self.assertIsNone(yushang_out["pool"][1]["zbc"])
        yushang_ladder = self.yushang_request(_YUSHANG_LADDER)
        self.assertEqual(yushang_ladder['ladder'], yushang_out['ladder'])
        self.assertEqual(yushang_ladder['total'], 3)
        self.assertEqual(yushang_ladder['pool'], yushang_out['pool'][:3])
        self.assertEqual(yushang_ladder['status'], 'ok')
        self.assertEqual(self.yushang_request()['total'], 4)
        self.yushang_json.assert_called_once()
        self.yushang_transfer.assert_called_once()

    def test_yushang_zb_does_not_use_nonconsecutive_count_as_streak(self):
        self.yushang_json.return_value = _yushang_topic(yushang_rows=(
            {"c": "002786", "n": "银宝山新", "p": 7890, "ztp": 8510, "zdp": 1.93798446655,
             "fbt": 93018, "zbc": 1, "zttj": {"days": 4, "ct": 3}, "hybk": "专用设备"},
        ))
        yushang_out = self.yushang_request(_YUSHANG_ZB, "date=2026-12-11")
        self.assertNotIn("ladder", yushang_out)
        yushang_row = yushang_out["pool"][0]
        self.assertEqual((yushang_row["price"], yushang_row["pct"], yushang_row["limit_price"], yushang_row["fbt"],
                          yushang_row["zbc"], yushang_row["lbc"], yushang_row["fund"]), (7.89, 1.938, 8.51, "093018", 1, None, None))

    def test_yushang_topic_premarket_holiday_and_weekend_pin_wire_date(self):
        for yushang_now, yushang_request_day in (
            (_YUSHANG_MON_PRE, "20261214"), (datetime(2026, 12, 13, 3, tzinfo=timezone.utc), "20261213"),
            (datetime(2026, 12, 14, 3, tzinfo=timezone.utc), "20261214"),
        ):
            with self.subTest(yushang_now=yushang_now):
                with yushang_m._YUSHANG_CACHE_LOCK:
                    yushang_m._YUSHANG_CACHE.clear()
                self.yushang_json.reset_mock()
                self.yushang_clock.return_value = yushang_now
                self.yushang_json.side_effect = [_yushang_topic(yushang_rows=(_yushang_zt("000001", "不能混入"),)),
                                                 _yushang_topic(yushang_rows=(_yushang_zt(),))]
                yushang_out = self.yushang_request()
                self.assertEqual([q["date"][0] for q in self.yushang_wire_queries()], [yushang_request_day, "20261211"])
                self.assertEqual((yushang_out["trade_date"], yushang_out["pool"][0]["code"]), (_YUSHANG_FRI, "000721"))
                self.assertTrue(yushang_out["stale"])

    def test_yushang_unverified_historical_matched_query_is_not_relabelled(self):
        self.yushang_json.return_value = _yushang_topic(yushang_rows=(_yushang_zt(lbc=2),))
        with self.assertRaisesRegex(RuntimeError, "requested date cannot be verified"):
            self.yushang_request(yushang_query="date=2026-12-08")
        self.yushang_json.assert_called_once()

    def test_yushang_preopen_empty_falls_back_but_confirmed_active_empty_is_valid(self):
        self.yushang_clock.return_value = _YUSHANG_MON_PRE
        self.yushang_json.side_effect = [_yushang_topic(20261214), _yushang_topic(yushang_rows=(_yushang_zt(),))]
        yushang_out = self.yushang_request()
        self.assertEqual(yushang_out["trade_date"], _YUSHANG_FRI)
        self.assertTrue(yushang_out["stale"])
        self.yushang_clock.return_value = datetime(2026, 12, 14, 2, tzinfo=timezone.utc)
        self.yushang_json.side_effect = [_yushang_topic(20261214)]
        yushang_out = self.yushang_request(_YUSHANG_ZB)
        self.assertEqual((yushang_out["trade_date"], yushang_out["total"], yushang_out["pool"]), ("2026-12-14", 0, []))
        self.assertFalse(yushang_out["stale"])

    def test_yushang_topic_provider_errors_never_cache_as_empty(self):
        self.yushang_json.side_effect = [
            {"rc": 102, "data": None},
            {"rc": 0, "data": None},
            {"rc": 0, "data": {"qdate": 20261211, "tc": 0, "pool": None}},
            _yushang_topic(yushang_total=15),
            _yushang_topic(yushang_rows=(_yushang_zt(),)),
        ]
        for _yushang_attempt in range(4):
            with self.assertRaises(RuntimeError):
                self.yushang_request()
        self.assertEqual(self.yushang_request()["total"], 1)
        self.assertEqual(self.yushang_json.call_count, 5)

    def test_yushang_bad_or_ambiguous_bootstrap_is_not_retried_with_credentials(self):
        self.yushang_transfer.side_effect = [b"<html>", _YUSHANG_PUBLIC_FIXTURE * 2, b"\xff", _YUSHANG_PUBLIC_FIXTURE]
        for _yushang_attempt in range(3):
            with self.assertRaisesRegex(RuntimeError, "public web configuration"):
                self.yushang_request()
        self.yushang_json.assert_not_called()
        self.yushang_json.return_value = _yushang_topic(yushang_rows=(_yushang_zt(),))
        self.yushang_request()
        self.assertEqual(self.yushang_transfer.call_args.args[0], yushang_a._YUSHANG_BOOTSTRAP)

    def test_yushang_pagination_stops_on_date_change_error_or_repeat(self):
        with mock.patch.object(yushang_a, "_YUSHANG_TOPIC_SIZE", 2):
            for yushang_second in (
                _yushang_topic(20261210, (_yushang_zt("000001", "不同日期"),), 3),
                RuntimeError("upstream unavailable"),
                _yushang_topic(yushang_rows=(_yushang_zt(),), yushang_total=3),
                _yushang_topic(yushang_rows=(_yushang_zt("000001", "变动总量"),), yushang_total=4),
            ):
                with self.subTest(yushang_second=yushang_second):
                    with yushang_m._YUSHANG_CACHE_LOCK:
                        yushang_m._YUSHANG_CACHE.clear()
                    self.yushang_json.reset_mock()
                    self.yushang_json.side_effect = [_yushang_topic(yushang_rows=(_yushang_zt(), _yushang_zt("002017", "东信和平")),
                                                                   yushang_total=3), yushang_second]
                    yushang_out = self.yushang_request()
                    self.assertTrue(yushang_out["partial"])
                    self.assertEqual((yushang_out["total"], len(yushang_out["pool"]), yushang_out["trade_date"]), (3, 2, _YUSHANG_FRI))
                    self.assertEqual([q["Pageindex"][0] for q in self.yushang_wire_queries()], ["0", "1"])

    def test_yushang_topic_pagination_completes_and_keeps_missing_ladder_unknown(self):
        self.yushang_json.side_effect = [_yushang_topic(yushang_rows=(_yushang_zt(),), yushang_total=2),
                                         _yushang_topic(yushang_rows=(_yushang_zt("000001", "一只样本", lbc=None),), yushang_total=2)]
        with mock.patch.object(yushang_a, "_YUSHANG_TOPIC_SIZE", 1):
            yushang_out = self.yushang_request()
        self.assertEqual((yushang_out["total"], len(yushang_out["pool"])), (2, 2))
        self.assertFalse(yushang_out["partial"])
        self.assertTrue(yushang_out["ladder_partial"])
        self.assertEqual(self.yushang_request(_YUSHANG_LADDER)['status'], 'partial')

    def test_yushang_lhb_finds_disclosure_day_and_preserves_same_code_distinct_reasons(self):
        self.yushang_clock.return_value = _YUSHANG_MON_PRE
        yushang_first = _yushang_bill_row()
        yushang_second = _yushang_bill_row(TRADE_ID=100462764, EXPLANATION="另一条披露", BILLBOARD_NET_AMT=100000000)
        yushang_bj = _yushang_bill_row("920298", "腾信精密", SECUCODE="920298.BJ", MARKET="BJ", TRADE_ID=100463536,
                                      CLOSE_PRICE=None, BILLBOARD_NET_AMT=-120000000, BILLBOARD_BUY_AMT=None)
        self.yushang_json.side_effect = [_yushang_bill([yushang_first], 271209),
                                         _yushang_bill([yushang_first, yushang_second, yushang_bj])]
        yushang_out = self.yushang_request(_YUSHANG_LHB)
        self.assertEqual([q["filter"][0] for q in self.yushang_wire_queries()], ["(TRADE_DATE<='2026-12-13')", "(TRADE_DATE='2026-12-11')"])
        self.assertEqual((yushang_out["total"], yushang_out["trade_date"], yushang_out["total_kind"]), (3, _YUSHANG_FRI, "disclosures"))
        self.assertTrue(yushang_out["stale"])
        self.assertFalse(yushang_out["partial"])
        self.assertEqual([r["code"] for r in yushang_out["pool"]], ["000530", "000530", "920298"])
        self.assertEqual((yushang_out["pool"][0]["price"], yushang_out["pool"][0]["net_amt"]), (12.89, 2.83216732))
        self.assertEqual((yushang_out["pool"][-1]["market"], yushang_out["pool"][-1]["price"], yushang_out["pool"][-1]["net_amt"]), ("bj", None, -1.2))
        self.assertIsNone(yushang_out["pool"][-1]["buy_amt"])

    def test_yushang_lhb_rejects_empty_or_mixed_date_for_explicit_request(self):
        self.yushang_clock.return_value = _YUSHANG_MON_PRE
        self.yushang_json.side_effect = [
            {"success": False, "code": 9201, "message": "返回数据为空", "result": None},
            _yushang_bill([_yushang_bill_row(), _yushang_bill_row(TRADE_DATE="2026-12-10 00:00:00")]),
        ]
        with self.assertRaises(RuntimeError):
            self.yushang_request(_YUSHANG_LHB, "date=2026-12-13")
        with self.assertRaisesRegex(RuntimeError, "mixes"):
            self.yushang_request(_YUSHANG_LHB, "date=2026-12-11")
        self.assertEqual(self.yushang_json.call_count, 2)

    def test_yushang_lhb_partial_pagination_does_not_mix_dates(self):
        yushang_first = _yushang_bill_row()
        yushang_second = _yushang_bill_row("920298", "腾信精密", TRADE_ID=100463536,
                                          BILLBOARD_NET_AMT=None, MARKET="BJ", SECUCODE="920298.BJ")
        self.yushang_json.side_effect = [_yushang_bill([yushang_first], 4), _yushang_bill([yushang_second], 4),
                                         _yushang_bill([_yushang_bill_row(TRADE_DATE="2026-12-10")], 4)]
        with mock.patch.object(yushang_a, "_YUSHANG_LHB_SIZE", 1):
            yushang_out = self.yushang_request(_YUSHANG_LHB, "date=2026-12-11")
        self.assertEqual([q["pageNumber"][0] for q in self.yushang_wire_queries()], ["1", "2", "3"])
        self.assertEqual((yushang_out["total"], len(yushang_out["pool"]), yushang_out["trade_date"]), (4, 2, _YUSHANG_FRI))
        self.assertTrue(yushang_out["partial"])
        self.assertIsNone(yushang_out["pool"][1]["net_amt"])

    def test_yushang_stale_recomputed_on_cache_hit_without_changing_timestamp(self):
        self.yushang_json.return_value = _yushang_topic(yushang_rows=(_yushang_zt(),))
        yushang_first = self.yushang_request()
        self.yushang_clock.return_value = datetime(2026, 12, 11, 4, tzinfo=timezone.utc)
        yushang_second = self.yushang_request()
        self.assertFalse(yushang_first["stale"])
        self.assertTrue(yushang_second["stale"])
        self.assertEqual(yushang_first["updated_at"], yushang_second["updated_at"])
        self.yushang_json.assert_called_once()

"""Frozen-clock contract and two-source opening trade checks without live HTTP."""
from datetime import datetime, timedelta, timezone
import json
import time
from unittest import TestCase, mock
from urllib.parse import parse_qs, urlsplit

import yushang_auction as yushang_auc
import yushang_markets as yushang_market


_YUSHANG_PATH = "/v1/astock/auction"
_YUSHANG_CN = timezone(timedelta(hours=8))
_YUSHANG_DAY = "2026-12-11"
_YUSHANG_NOW = datetime.fromisoformat(f"{_YUSHANG_DAY}T09:28:00+08:00")


class YushangAuctionTests(TestCase):
    def setUp(self):
        self.yushang_cache_clear()
        self.addCleanup(self.yushang_cache_clear)
        yushang_now_patch = mock.patch.object(yushang_market, "_yushang_now", return_value=_YUSHANG_NOW)
        self.yushang_now = yushang_now_patch.start()
        self.addCleanup(yushang_now_patch.stop)
        yushang_fetch_patch = mock.patch.object(yushang_market, "_yushang_transfer", side_effect=self.yushang_response)
        self.yushang_fetch = yushang_fetch_patch.start()
        self.addCleanup(yushang_fetch_patch.stop)
        self.yushang_trends = {}
        self.yushang_ticks = {}

    @staticmethod
    def yushang_cache_clear():
        with yushang_market._YUSHANG_CACHE_LOCK:
            for yushang_key in list(yushang_market._YUSHANG_CACHE):
                if yushang_key[0] == "opening-auction":
                    del yushang_market._YUSHANG_CACHE[yushang_key]

    def yushang_response(self, yushang_url, yushang_deadline):
        yushang_parts = urlsplit(yushang_url)
        yushang_host = yushang_parts.hostname
        yushang_query = parse_qs(yushang_parts.query)
        self.assertEqual(yushang_parts.scheme, "https")
        self.assertFalse(yushang_parts.fragment)
        if yushang_host == "push2his.eastmoney.com":
            self.assertEqual(yushang_parts.path, "/api/qt/stock/trends2/get")
            self.assertEqual(set(yushang_query), {"secid", "fields1", "fields2", "ndays", "iscr"})
            self.assertEqual(yushang_query["ndays"], ["1"])
            self.assertEqual(yushang_query["iscr"], ["1"])
            yushang_market_id, yushang_code = yushang_query["secid"][0].split(".")
            yushang_symbol = ("sh" if yushang_market_id == "1" else "sz") + yushang_code
            yushang_packet = self.yushang_trends.get(yushang_symbol, {"rc": 0, "data": None})
            if isinstance(yushang_packet, Exception):
                raise yushang_packet
            return json.dumps(yushang_packet).encode("utf-8")
        self.assertEqual(yushang_host, "stock.gtimg.cn")
        self.assertEqual(yushang_parts.path, "/data/index.php")
        self.assertEqual(set(yushang_query), {"appn", "action", "c", "p"})
        self.assertEqual(yushang_query["appn"], ["detail"])
        self.assertEqual(yushang_query["action"], ["data"])
        self.assertEqual(yushang_query["p"], ["0"])
        yushang_symbol = yushang_query["c"][0]
        yushang_ticks = self.yushang_ticks[yushang_symbol]
        if isinstance(yushang_ticks, Exception):
            raise yushang_ticks
        if isinstance(yushang_ticks, bytes):
            return yushang_ticks
        return (f"v_detail_data_{yushang_symbol}=" + json.dumps([0, yushang_ticks]) + ";").encode("ascii")

    def yushang_stage(self, yushang_symbol="sz000001", *, yushang_day=_YUSHANG_DAY, yushang_px="12.10",
                     yushang_prev="12.09", yushang_vol="9351", yushang_amt="11314710.00",
                     yushang_time="09:25:00", yushang_qq_amt=None):
        self.yushang_trends[yushang_symbol] = {"rc": 0, "data": {"code": yushang_symbol[2:],
            "market": int(yushang_symbol.startswith("sh")), "name": "数据样本", "preClose": yushang_prev,
            "trends": [f"{yushang_day} 09:25,99,99,99,99,0,0.00,99",
                       f"{yushang_day} 09:26,{','.join([yushang_px] * 4)},{yushang_vol},{yushang_amt},{yushang_px}",
                       f"{yushang_day} 09:30,99,99,99,99,999,9990000.00,99"]}}
        self.yushang_ticks[yushang_symbol] = (
            f"0/{yushang_time}/{yushang_px}/0.01/{yushang_vol}/{yushang_qq_amt or yushang_amt}/B"
            "|1/09:30:02/99/0.01/999/9990000/S"
        )

    def yushang_request(self, yushang_query="", yushang_path=_YUSHANG_PATH):
        return yushang_auc.yushang_auction_request(yushang_path, yushang_query, time.monotonic() + 5)

    def test_yushang_preopen_session_pending_and_weekend_make_no_requests(self):
        for yushang_stamp, yushang_expected in (("2026-12-14T09:14:59+08:00", "not_started"),
            ("2026-12-14T09:15:00+08:00", "pending"), ("2026-12-14T09:24:59+08:00", "pending"),
            ("2026-12-12T11:00:00+08:00", "closed")):
            with self.subTest(yushang_stamp=yushang_stamp):
                self.yushang_now.return_value = datetime.fromisoformat(yushang_stamp).astimezone(timezone.utc)
                yushang_payload = self.yushang_request()
                self.assertEqual(yushang_payload["status"], yushang_expected)
                self.assertEqual(yushang_payload["pool"], [])
                self.assertIsNone(yushang_payload["trade_date"])
                self.assertIsNone(yushang_payload["updated_at"])
                self.assertTrue(yushang_payload["partial"])
        self.yushang_fetch.assert_not_called()

    def test_yushang_default_real_schema_is_ranked_and_never_claims_full_market(self):
        self.yushang_stage()
        self.yushang_stage("sh600519", yushang_px="1538.68", yushang_prev="1525.52", yushang_vol="866",
                          yushang_amt="133249688.00", yushang_time="09:25:01")
        self.yushang_stage("sz300750", yushang_px="198.80", yushang_prev="202.12", yushang_vol="6112",
                          yushang_amt="121509740.00", yushang_qq_amt="121509741")
        yushang_payload = self.yushang_request()
        self.assertEqual(yushang_payload["status"], "ok")
        self.assertEqual(yushang_payload["scope"], "default_sample")
        self.assertEqual(yushang_payload["basis"], "opening_auction_final")
        self.assertEqual(yushang_payload["sample_size"], 4)
        self.assertEqual(yushang_payload["total"], 3)
        self.assertEqual(yushang_payload["trade_date"], _YUSHANG_DAY)
        self.assertEqual(yushang_payload["as_of"], f"{_YUSHANG_DAY}T09:25:01+08:00")
        self.assertEqual(yushang_payload["updated_at"], f"{_YUSHANG_DAY}T01:28:00Z")
        self.assertEqual(yushang_payload["missing"], ["688981"])
        self.assertEqual(yushang_payload["volume_unit"], "lot")
        self.assertEqual(yushang_payload["shares_per_lot"], 100)
        self.assertEqual(yushang_payload["amount_unit"], "CNY")
        self.assertFalse(yushang_payload["stale"])
        self.assertTrue(yushang_payload["partial"])
        self.assertEqual([(yushang_row["code"], yushang_row["pct"]) for yushang_row in yushang_payload["pool"]],
                         [("600519", 0.86), ("000001", 0.08), ("300750", -1.64)])
        self.assertEqual(yushang_payload["pool"][0]["trade_time"], f"{_YUSHANG_DAY}T09:25:01+08:00")
        self.assertEqual(yushang_payload["pool"][0]["price"], 1538.68)
        self.assertEqual(yushang_payload["pool"][0]["volume"], 866)
        self.assertEqual(yushang_payload["pool"][0]["amount"], 133249688)
        self.assertTrue(all("样本" in yushang_row["reason"] for yushang_row in yushang_payload["pool"]))
        self.assertEqual(self.yushang_fetch.call_count, 7)

    def test_yushang_raw_percent_encoded_codes_are_normalized_coalesced_and_isolated_by_day(self):
        self.yushang_stage()
        yushang_first = self.yushang_request("codes=sz000001%2C000001.SZ")
        self.assertEqual(yushang_first["sample_size"], 1)
        self.assertEqual(yushang_first["scope"], "requested_sample")
        yushang_first["pool"][0]["price"] = 999
        self.assertEqual(self.yushang_request("codes=000001")["pool"][0]["price"], 12.1)
        self.assertEqual(self.yushang_fetch.call_count, 2)
        self.yushang_now.return_value = datetime(2026, 12, 14, 9, 31, tzinfo=_YUSHANG_CN)
        yushang_next = self.yushang_request("codes=000001")
        self.assertEqual(yushang_next["pool"], [])
        self.assertEqual(yushang_next["status"], "unverified")
        self.assertIsNone(yushang_next["trade_date"])
        self.assertTrue(yushang_next["stale"])
        self.assertEqual(self.yushang_fetch.call_count, 3)

    def test_yushang_malformed_queries_fail_without_network(self):
        for yushang_query in ("date=2026-12-11", "codes=%GG", "codes=%FF", "codes=", "codes=sh000001",
                              "codes=bj920001", "codes=510300", "codes=600519%26c%3Dsh600000",
                              "codes=600519&codes=000001", "codes=600519,000001,300750,688981,002594",
                              "codes=600519,", "codes=12+34", "codes=%2536%2530%2530%2535%2531%2539"):
            with self.subTest(yushang_query=yushang_query), self.assertRaises(ValueError):
                self.yushang_request(yushang_query)
        self.assertIsNone(self.yushang_request("junk=%GG", "/v1/astock/auction/"))
        self.yushang_fetch.assert_not_called()

    def test_yushang_no_dated_execution_no_fetch_of_undated_ticks(self):
        for yushang_replacement in ("09:25", "09:30", "15:00"):
            with self.subTest(yushang_replacement=yushang_replacement):
                self.yushang_cache_clear()
                self.yushang_stage()
                yushang_trends = self.yushang_trends["sz000001"]["data"]["trends"]
                yushang_trends[1] = yushang_trends[1].replace("09:26", yushang_replacement)
                self.assertEqual(self.yushang_request("codes=000001")["status"], "unverified")
        self.assertEqual(self.yushang_fetch.call_count, 3)

    def test_yushang_wrong_date_time_or_mismatched_tape_fails_closed(self):
        for yushang_mutation in (("yushang_day", "2026-12-14"), ("yushang_time", "09:24:59"),
                                 ("yushang_time", "09:30:00"), ("yushang_qq_amt", "11314715"),
                                 ("yushang_vol", "0"), ("yushang_prev", "NaN"), ("yushang_amt", "99999999.00")):
            with self.subTest(yushang_mutation=yushang_mutation):
                self.yushang_cache_clear()
                self.yushang_stage(**{yushang_mutation[0]: yushang_mutation[1]})
                yushang_payload = self.yushang_request("codes=000001")
                self.assertEqual(yushang_payload["status"], "unverified")
                self.assertIsNone(yushang_payload["trade_date"])
                self.assertEqual(yushang_payload["total"], 0)
        self.yushang_cache_clear()
        self.yushang_stage()
        self.yushang_ticks["sz000001"] += "|2/09:25:02/12.10/0.01/1234/1493140/S"
        self.assertEqual(self.yushang_request("codes=000001")["status"], "unverified")

    def test_yushang_future_time_on_current_date_is_rejected(self):
        self.yushang_now.return_value = datetime.fromisoformat(f"{_YUSHANG_DAY}T09:25:01+08:00")
        self.yushang_stage(yushang_time="09:25:02")
        self.assertEqual(self.yushang_request("codes=000001")["status"], "unverified")

    def test_yushang_identity_and_non_data_detail_are_sanitized_failures(self):
        self.yushang_stage()
        self.yushang_trends["sz000001"]["data"]["market"] = 1
        with self.assertRaisesRegex(RuntimeError, "^opening auction upstream unavailable$"):
            self.yushang_request("codes=000001")
        self.yushang_stage()
        self.yushang_ticks["sz000001"] = b"v_detail_data_sh600519=[0,\"\"]; alert('bad')"
        with self.assertRaisesRegex(RuntimeError, "^opening auction upstream unavailable$"):
            self.yushang_request("codes=000001")
        self.yushang_trends["sz000001"] = RuntimeError("private source URL and query")
        with self.assertRaisesRegex(RuntimeError, "^opening auction upstream unavailable$") as yushang_exc:
            self.yushang_request("codes=000001")
        self.assertIsNone(yushang_exc.exception.__cause__)

    def test_yushang_partial_success_never_echoes_upstream_error(self):
        self.yushang_stage()
        self.yushang_trends["sh600519"] = RuntimeError("private detail text")
        yushang_payload = self.yushang_request("codes=000001%2C600519")
        self.assertEqual(yushang_payload["status"], "ok")
        self.assertEqual(yushang_payload["missing"], ["600519"])
        self.assertNotIn("private", json.dumps(yushang_payload))

"""Fixture-only checks of market feed contracts and fail-closed branches."""
from datetime import datetime, timezone
from hashlib import sha256
import re
import time
from unittest import TestCase, mock
from urllib.parse import parse_qs, urlsplit

import yushang_astock as yushang_stock
import yushang_close_feed as yushang_feed
import yushang_markets as yushang_market

_YUSHANG_DAY = "2026-12-15"
_YUSHANG_NOW = datetime(2026, 12, 15, 8, 30, tzinfo=timezone.utc)
_YUSHANG_AS_OF = "2026-12-15T07:00:00Z"
_YUSHANG_BOOT = (b'var a="00000000000000000000000000000000",b="wz.ztzt",c={ztgc:{url:"getTopicZTPool"},'
                 b'dtgc:{url:"getTopicDTPool",params:{sort:"fund:asc"}}};')


def _yushang_quote(yushang_code, *, yushang_ts="20261215150000", yushang_amount="700000001001", yushang_name=None):
    yushang_fields = [""] * 38
    yushang_fields[1] = yushang_name or ("模拟ETF" if yushang_code in yushang_feed._YUSHANG_ETFS else "模拟指数")
    yushang_fields[2:7] = [yushang_code[2:], "3000.01", "2900", "2950", "22000"]
    yushang_fields[30:38] = [yushang_ts, "100.01", "3.45", "3050", "2900",
                             f"3000.01/22000/{yushang_amount}", "22000", "70000000"]
    return f'v_{yushang_code}="' + "~".join(yushang_fields) + '";\n'


def _yushang_wire(yushang_rows, *, yushang_total=None, **yushang_meta):
    return {"rc": 0, "data": {"qdate": 20261215, "tc": len(yushang_rows) if yushang_total is None else yushang_total,
                              "pool": yushang_rows, **yushang_meta}}


def _yushang_zt(yushang_code="600001", yushang_lbc=3):
    return {"c": yushang_code, "n": "模拟股份", "p": 9000, "zdp": 10, "lbc": yushang_lbc, "fbt": 140101}


def _yushang_zb(yushang_code="600002", **yushang_extra):
    return {"c": yushang_code, "n": "模拟炸板", "p": 8230, "ztp": 9000, "zbc": 1, "zdp": -2, **yushang_extra}


def _yushang_dt(yushang_code="600003", yushang_days=2):
    return {"c": yushang_code, "n": "模拟跌停", "p": 9000, "zdp": -10, "days": yushang_days, "lbt": 145932}


def _yushang_industry(yushang_rows, yushang_total=None):
    return {"rc": 0, "data": {"total": len(yushang_rows) if yushang_total is None else yushang_total,
                              "diff": [{"f12": f"BK{yushang_code:04d}", "f13": 90,
                                        "f2": 600, "f14": "模拟行业", "f3": yushang_pct,
                                        "f124": int(datetime(2026, 12, 15, 7, tzinfo=timezone.utc).timestamp())}
                                       for yushang_code, yushang_pct in yushang_rows]}}


class YushangCloseFeedTests(TestCase):
    def setUp(self):
        yushang_market._YUSHANG_CACHE.clear()
        self.yushang_quotes = [_yushang_quote(yushang_code) for yushang_code in yushang_feed._YUSHANG_QUOTE_BATCH]
        self.yushang_topic_responses = {"zt": _yushang_wire([_yushang_zt(), _yushang_zt("600005"), _yushang_zt("000001", 1)]),
                                        "zb": _yushang_wire([_yushang_zb()]), "dt": _yushang_wire([_yushang_dt()])}
        self.yushang_industry_response = _yushang_industry([(1, 2), (2, 0), (3, -1)])
        self.yushang_boot = _YUSHANG_BOOT
        for yushang_attr, yushang_name, yushang_side in (("yushang_clock", "_yushang_now", None),
                          ("yushang_transfer", "_yushang_transfer", self.yushang_fake_transfer),
                          ("yushang_json", "_yushang_json", self.yushang_fake_json)):
            yushang_patch = mock.patch.object(yushang_market, yushang_name, return_value=_YUSHANG_NOW) if yushang_side is None else (
                mock.patch.object(yushang_market, yushang_name, side_effect=yushang_side))
            setattr(self, yushang_attr, yushang_patch.start())
            self.addCleanup(yushang_patch.stop)

    def yushang_fake_transfer(self, yushang_url, yushang_deadline):
        self.assertGreater(yushang_deadline, time.monotonic())
        if yushang_url.startswith(yushang_market._YUSHANG_QUOTE):
            return "".join(self.yushang_quotes).encode("gb18030")
        if yushang_url == yushang_stock._YUSHANG_BOOTSTRAP:
            return self.yushang_boot
        if yushang_url == yushang_market._YUSHANG_BREADTH:
            return ('''<span class="market-activity-time">2026-12-15 15:00:00</span>
                    <div class="market-activity-chart-right-side-table"><table><tr>
                    <td>上涨</td><td>1126</td><td>下跌</td><td>3987</td><td>平盘</td><td>106</td>
                    </tr></table></div>''').encode("utf-8")
        self.fail("unexpected source")

    def yushang_fake_json(self, yushang_url, yushang_deadline):
        self.assertGreater(yushang_deadline, time.monotonic())
        yushang_base = yushang_url.partition("?")[0]
        yushang_params = parse_qs(urlsplit(yushang_url).query)
        if yushang_base == yushang_market._YUSHANG_INDUSTRY:
            self.assertEqual(yushang_params["fs"], ["m:90+t:2+f:!50"])
            return self.yushang_industry_response
        for yushang_kind, yushang_topic in yushang_stock._YUSHANG_TOPICS.items():
            if yushang_base == yushang_topic:
                self.assertEqual(yushang_params["date"], ["20261215"])
                self.assertEqual(yushang_params["sort"], ["fund:asc" if yushang_kind == "dt" else "fbt:asc"])
                return self.yushang_topic_responses[yushang_kind]
        self.fail("unexpected source")

    def yushang_request(self):
        return yushang_feed.yushang_fetch_close(_YUSHANG_DAY, time.monotonic() + 40)

    def test_yushang_close_schema_native_rank_exact_yuan_counts_and_pool_facts(self):
        yushang_out = self.yushang_request()
        self.assertEqual({"trade_date", "collected_at", "indices", "breadth", "sectors", "sector_basis",
                          "zt", "zb", "dt", "amount", "amount_scope", "amount_source"}, set(yushang_out))
        self.assertEqual((yushang_out["trade_date"], yushang_out["collected_at"]), (_YUSHANG_DAY, "2026-12-15T08:30:00Z"))
        self.assertEqual((len(yushang_out["indices"]), yushang_out["sector_basis"], yushang_out["amount"]),
                         (5, "industry", 1400000002002))
        self.assertNotEqual(yushang_out["indices"][0]["as_of"], yushang_out["collected_at"])
        self.assertEqual(yushang_out["indices"][0]["pct"], 3.45)
        self.assertEqual((yushang_out["breadth"]["total"], yushang_out["breadth"]["as_of"], yushang_out["breadth"]["amount"]),
                         (5219, _YUSHANG_AS_OF, None))
        self.assertEqual([yushang_row["pct"] for yushang_row in yushang_out["sectors"]], [2, 0, -1])
        self.assertTrue(all(yushang_row["proxy"] is None for yushang_row in yushang_out["sectors"]))
        self.assertEqual({yushang_row["lbc"] for yushang_row in yushang_out["zt"]["leaders"]}, {3})
        self.assertEqual(len(yushang_out["zt"]["leaders"]), 2)
        for yushang_kind, yushang_expected in (("zt", 3), ("zb", 1), ("dt", 1)):
            yushang_pool = yushang_out[yushang_kind]
            self.assertEqual(yushang_pool["total"], yushang_expected)
            self.assertIsNone(yushang_pool["as_of"])
            self.assertIsNotNone(re.fullmatch(r"[0-9a-f]{64}", yushang_pool["digest"]))
            self.assertNotIn("pool", yushang_pool)

    def test_yushang_invalid_day_preclose_weekend_deadline_make_no_requests(self):
        for yushang_day, yushang_clock in ((_YUSHANG_DAY, datetime(2026, 12, 15, 6, 59, tzinfo=timezone.utc)),
                                           ("2026-12-12", datetime(2026, 12, 12, 8, tzinfo=timezone.utc)),
                                           ("2026-12-14", _YUSHANG_NOW), ("20261215", _YUSHANG_NOW)):
            self.yushang_clock.return_value = yushang_clock
            with self.assertRaises(ValueError):
                yushang_feed.yushang_fetch_close(yushang_day, float("inf"))
        self.yushang_clock.return_value = _YUSHANG_NOW
        with self.assertRaises(ValueError):
            yushang_feed.yushang_fetch_close(_YUSHANG_DAY, float("inf"))
        yushang_out = yushang_feed.yushang_fetch_close(_YUSHANG_DAY, time.monotonic() - 1)
        self.assertEqual(yushang_out["indices"], [])
        self.assertIsNone(yushang_out["zt"])
        self.yushang_transfer.assert_not_called()
        self.yushang_json.assert_not_called()

    def test_yushang_old_premarket_future_missing_and_duplicate_quotes_do_not_fill(self):
        self.yushang_quotes = [_yushang_quote("sh000001", yushang_ts="20261214160000"),
                               _yushang_quote("sz399106", yushang_ts="20261215145959"),
                               _yushang_quote("sz399001", yushang_ts="20261215163001"),
                               _yushang_quote("sh000688", yushang_ts=""),
                               _yushang_quote("sh000300"), _yushang_quote("sh000300", yushang_amount="1"),
                               _yushang_quote("sz399006")]
        yushang_out = self.yushang_request()
        self.assertEqual([yushang_row["code"] for yushang_row in yushang_out["indices"]], ["sz399006"])
        self.assertIsNone(yushang_out["amount"])

    def test_yushang_no_wan_yuan_approximation_or_partial_market_amount(self):
        self.yushang_quotes = [_yushang_quote("sh000001", yushang_amount="700000001001"),
                               _yushang_quote("sz399106", yushang_amount="70000000")]
        self.assertIsNone(self.yushang_request()["amount"])

    def test_yushang_one_unavailable_provider_keeps_independent_sections(self):
        def yushang_transfer(yushang_url, yushang_deadline):
            if yushang_url.startswith(yushang_market._YUSHANG_QUOTE):
                raise RuntimeError("source timeout")
            return self.yushang_fake_transfer(yushang_url, yushang_deadline)

        self.yushang_transfer.side_effect = yushang_transfer
        yushang_out = self.yushang_request()
        self.assertEqual(yushang_out["indices"], [])
        self.assertIsNone(yushang_out["amount"])
        self.assertEqual(yushang_out["sector_basis"], "industry")
        self.assertIsNotNone(yushang_out["breadth"])
        self.assertIsNotNone(yushang_out["dt"])

    def test_yushang_pre_close_breadth_time_is_not_treated_as_close(self):
        with mock.patch.object(yushang_market, "_yushang_breadth", return_value={"as_of": "2026-12-15T06:59:59Z"}):
            self.assertIsNone(self.yushang_request()["breadth"])

    def test_yushang_industry_two_ends_verified_rank_and_etf_fallback(self):
        with mock.patch.object(yushang_market, "_YUSHANG_INDUSTRY_RANK_SIZE", 2):
            yushang_top = _yushang_industry([(1, 3), (2, 1)], 10)
            yushang_bottom = _yushang_industry([(4, -3), (3, -1)], 10)
            self.yushang_json.side_effect = [*self.yushang_topic_responses.values(), yushang_top, yushang_bottom]
            yushang_out = self.yushang_request()
            self.assertEqual([yushang_row["pct"] for yushang_row in yushang_out["sectors"]], [3, 1, -1, -3])
            yushang_bottom["data"]["diff"][0]["f124"] += 1
            self.yushang_json.side_effect = [yushang_top, yushang_bottom]
            yushang_out = self.yushang_request()
            self.assertEqual(yushang_out["sector_basis"], "etf")
            self.assertEqual({yushang_row["proxy"] for yushang_row in yushang_out["sectors"]}, set(yushang_feed._YUSHANG_ETFS))
            self.assertTrue(all(yushang_row["code"] == yushang_row["proxy"] for yushang_row in yushang_out["sectors"]))

    def test_yushang_incomplete_etf_list_is_not_published(self):
        self.yushang_quotes = [yushang_quote for yushang_quote in self.yushang_quotes if not yushang_quote.startswith("v_sh512480=")]
        self.yushang_industry_response = {"rc": 1}
        yushang_out = self.yushang_request()
        self.assertEqual(yushang_out["sectors"], [])
        self.assertIsNone(yushang_out["sector_basis"])

    def test_yushang_distinct_post_close_cache_and_75_second_expiry(self):
        yushang_stock.yushang_astock_request("/v1/astock/zt", "date=2026-12-15", time.monotonic() + 10)
        self.yushang_json.assert_called_once()
        self.yushang_request()
        yushang_now = time.monotonic()
        yushang_key = ("astock-close", "zt", datetime.fromisoformat(_YUSHANG_DAY).date())
        yushang_expires, yushang_before = yushang_market._YUSHANG_CACHE[yushang_key]
        self.assertTrue(74 < yushang_expires - yushang_now <= 75)
        self.yushang_topic_responses["zt"] = _yushang_wire([])
        self.assertEqual(self.yushang_request()["zt"]["total"], len(yushang_before))
        yushang_market._YUSHANG_CACHE[yushang_key] = (yushang_now - 0.1, yushang_before)
        self.assertEqual(self.yushang_request()["zt"]["total"], 0)

    def test_yushang_pool_bad_date_partial_duplicate_and_contradiction_fail_closed(self):
        for yushang_kind, yushang_wire_value in (
            ("zt", _yushang_wire([_yushang_zt()], qdate=20261214)),
            ("zt", _yushang_wire([_yushang_zt()], yushang_total=2)),
            ("zt", _yushang_wire([_yushang_zt()], partial=True)),
            ("zt", _yushang_wire([_yushang_zt()], partial=0)),
            ("zt", _yushang_wire([_yushang_zt(), _yushang_zt()])),
            ("zt", _yushang_wire([_yushang_zt(yushang_lbc=None)])),
            ("zt", _yushang_wire([{**_yushang_zt(), "m": 0}])),
            ("zt", _yushang_wire([{**_yushang_zt(), "n": "<不可信>"}])),
            ("zb", _yushang_wire([_yushang_zb(p=9000)])),
            ("dt", _yushang_wire([_yushang_dt(yushang_days=None)])),
            ("dt", _yushang_wire([_yushang_dt(yushang_days=True)])),
        ):
            with self.subTest(yushang_kind=yushang_kind, yushang_wire=yushang_wire_value):
                yushang_default = self.yushang_topic_responses[yushang_kind]
                self.yushang_topic_responses[yushang_kind] = yushang_wire_value
                yushang_market._YUSHANG_CACHE.clear()
                self.assertIsNone(self.yushang_request()[yushang_kind])
                self.yushang_topic_responses[yushang_kind] = yushang_default

    def test_yushang_limit_price_conflict_is_not_a_timeout(self):
        self.yushang_topic_responses['zb'] = _yushang_wire([_yushang_zb(p=9000)])
        yushang_out = self.yushang_request()
        self.assertIsNone(yushang_out['zb'])
        self.assertEqual(yushang_out['pool_conflicts'], {'zb': 'limit_price'})
        yushang_market._YUSHANG_CACHE.clear()
        self.yushang_topic_responses['zb'] = {'rc': 1}
        self.assertNotIn('pool_conflicts', self.yushang_request())

    def test_yushang_complete_pool_pagination_checks_second_page_and_digests(self):
        yushang_on = datetime.fromisoformat(_YUSHANG_DAY).date()
        yushang_rows = [_yushang_zt("600001", 2), _yushang_zt("600002", 1)]
        with mock.patch.object(yushang_stock, "_YUSHANG_TOPIC_SIZE", 1):
            self.yushang_json.side_effect = [_yushang_wire(yushang_rows[:1], yushang_total=2),
                                             _yushang_wire(yushang_rows[1:], yushang_total=2)]
            yushang_valid = yushang_stock._yushang_close_topic("zt", yushang_on, time.monotonic() + 10)
            yushang_summary = yushang_feed._yushang_pool_summary("zt", yushang_valid)
            self.assertEqual(yushang_summary["digest"], sha256(b'[["600001",2],["600002",1]]').hexdigest())
            self.assertEqual(yushang_summary, yushang_feed._yushang_pool_summary("zt", yushang_valid[::-1]))
            yushang_valid[1]["streak"] = 2
            self.assertNotEqual(yushang_summary["digest"], yushang_feed._yushang_pool_summary("zt", yushang_valid)["digest"])
            yushang_market._YUSHANG_CACHE.clear()
            self.yushang_json.side_effect = [_yushang_wire(yushang_rows[:1], yushang_total=2),
                                             _yushang_wire(yushang_rows[1:], yushang_total=2, qdate=20261214)]
            with self.assertRaisesRegex(RuntimeError, "coverage mismatch"):
                yushang_stock._yushang_close_topic("zt", yushang_on, time.monotonic() + 10)

    def test_yushang_pool_membership_cannot_be_both_sealed_and_failed(self):
        self.yushang_topic_responses["zb"] = _yushang_wire([_yushang_zb("600001")])
        yushang_out = self.yushang_request()
        self.assertIsNone(yushang_out["zt"])
        self.assertIsNone(yushang_out["zb"])
        self.assertEqual(yushang_out["dt"]["total"], 1)
        self.yushang_topic_responses["zb"] = _yushang_wire([_yushang_zb("600003")])
        yushang_market._YUSHANG_CACHE.clear()
        yushang_out = self.yushang_request()
        self.assertEqual(yushang_out["zb"]["total"], 1)
        self.assertEqual(yushang_out["dt"]["total"], 1)

    def test_yushang_down_pool_requires_public_support_and_does_not_expose_live_route(self):
        self.yushang_boot = _YUSHANG_BOOT.split(b"dtgc:", 1)[0]
        self.assertIsNone(self.yushang_request()["dt"])
        self.assertFalse(any("getTopicDTPool" in yushang_call.args[0] for yushang_call in self.yushang_json.call_args_list))
        self.assertIsNone(yushang_market.yushang_market_request("/v1/astock/dt", ""))

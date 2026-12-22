"""Offline breadth checks, including actual loopback HTTP with a temporary database."""
from datetime import datetime, timedelta, timezone
from http.client import HTTPConnection
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase, mock

from yushang_access import yushang_key_action
from yushang_collector import YushangServer, yushang_init_db
import yushang_markets as yushang_m


_YUSHANG_PATH = "/v1/market/breadth"
_YUSHANG_SOURCE = "https://legulegu.com/stockdata/market-activity"
_YUSHANG_NOW = datetime(2026, 12, 11, 2, 0, tzinfo=timezone.utc)
_YUSHANG_ROW = "<tr><td>上涨</td><td><b>2,123</b></td><td>下跌</td><td>3001</td><td>平盘</td><td>77</td></tr>"


def _yushang_page(yushang_row=_YUSHANG_ROW, yushang_timestamp="2026-12-11 09:59:20"):
    yushang_time = (f'<span class="market-activity-time">{yushang_timestamp}</span>'
                    if yushang_timestamp is not None else "")
    return f'''<html><body>{yushang_time}
        <div class="market-activity-chart-right-side-table">
          <table><tbody>{yushang_row}
            <tr><td>涨停</td><td>50</td><td>跌停</td><td>5</td><td>停牌</td><td>30</td></tr>
          </tbody></table>
        </div>
        <table>{_YUSHANG_ROW.replace("3001", "9999")}</table>
    </body></html>'''.encode("utf-8")


class YushangBreadthTests(TestCase):
    def setUp(self):
        with yushang_m._YUSHANG_CACHE_LOCK:
            yushang_m._YUSHANG_CACHE.clear()
        yushang_clock = mock.patch.object(yushang_m, "_yushang_now", return_value=_YUSHANG_NOW)
        yushang_transfer = mock.patch.object(yushang_m, "_yushang_transfer", return_value=_yushang_page())
        self.yushang_clock = yushang_clock.start()
        self.yushang_transfer = yushang_transfer.start()
        self.addCleanup(yushang_clock.stop)
        self.addCleanup(yushang_transfer.stop)

    def test_yushang_success_uses_fixed_source_and_counts_only_visible_breadth_row(self):
        self.assertIn(_YUSHANG_PATH, yushang_m.YUSHANG_MARKET_PATHS)
        self.assertIn(_YUSHANG_SOURCE, yushang_m._YUSHANG_FIXED_GET)
        self.assertEqual(yushang_m.yushang_market_request(_YUSHANG_PATH, ""), {
            "adv": 2123, "dec": 3001, "flat": 77, "total": 5201, "as_of": "2026-12-11T01:59:20Z",
            "stale": False, "source": "legulegu_market_activity", "scope": "sh_sz_a_shares", "partial": True,
            "up": [], "down": [], "industries": [],
        })
        self.yushang_transfer.assert_called_once_with(_YUSHANG_SOURCE, mock.ANY)

    def test_yushang_cache_rechecks_age_and_does_not_expose_shared_state(self):
        yushang_first = yushang_m.yushang_market_request(_YUSHANG_PATH, "")
        yushang_first["adv"] = 0
        yushang_first["industries"].append({"name": "invalid"})
        self.yushang_clock.return_value = _YUSHANG_NOW + timedelta(seconds=81)
        yushang_result = yushang_m.yushang_market_request(_YUSHANG_PATH, "")
        self.assertTrue(yushang_result["stale"])
        self.assertEqual(yushang_result["as_of"], yushang_first["as_of"])
        self.assertEqual(yushang_result["adv"], 2123)
        self.assertEqual(yushang_result["industries"], [])
        self.yushang_transfer.assert_called_once()

    def test_yushang_stale_uses_only_valid_source_time(self):
        for yushang_stamp, yushang_as_of in ((None, None), ("no time", None), ("2026-02-31 10:00:00", None),
                                            ("0001-01-01 00:00:00", None), ("2026-12-11 10:00:01", None),
                                            ("2026-12-10 15:00:00", "2026-12-10T07:00:00Z")):
            with self.subTest(yushang_stamp=yushang_stamp):
                yushang_m._YUSHANG_CACHE.clear()
                self.yushang_transfer.return_value = _yushang_page(yushang_timestamp=yushang_stamp)
                yushang_result = yushang_m.yushang_market_request(_YUSHANG_PATH, "")
                self.assertIs(yushang_result["stale"], True)
                self.assertEqual(yushang_result["as_of"], yushang_as_of)
        self.yushang_clock.return_value = datetime(2026, 12, 13, 2, 0, tzinfo=timezone.utc)
        self.assertTrue(yushang_m.yushang_market_request(_YUSHANG_PATH, "")["stale"])

    def test_yushang_missing_conflicting_and_malformed_counts_fail_without_caching(self):
        for yushang_bad in (b"<html>Unavailable</html>", b"\xff", _yushang_page(""),
                            _yushang_page(_YUSHANG_ROW * 2), _yushang_page(_YUSHANG_ROW.replace("平盘", "停牌")),
                            _yushang_page(_YUSHANG_ROW.replace("3001", "-1")),
                            _yushang_page(_YUSHANG_ROW.replace("2,123", "0").replace("3001", "0").replace("77", "0")),
                            _yushang_page().replace(b"</tbody></table>", b"</tbody>", 1)):
            with self.subTest(yushang_bad=yushang_bad[:70]):
                self.yushang_transfer.return_value = yushang_bad
                with self.assertRaises(RuntimeError):
                    yushang_m.yushang_market_request(_YUSHANG_PATH, "")
                self.assertNotIn(("breadth",), yushang_m._YUSHANG_CACHE)
        self.yushang_transfer.return_value = _yushang_page()
        self.assertEqual(yushang_m.yushang_market_request(_YUSHANG_PATH, "")["flat"], 77)

    def test_yushang_failed_refresh_does_not_return_an_expired_snapshot(self):
        yushang_m.yushang_market_request(_YUSHANG_PATH, "")
        yushang_expired = yushang_m._YUSHANG_CACHE[("breadth",)][0] + 1
        self.yushang_transfer.side_effect = RuntimeError("upstream timeout")
        with mock.patch.object(yushang_m.time, "monotonic", return_value=yushang_expired):
            with self.assertRaisesRegex(RuntimeError, "upstream timeout"):
                yushang_m.yushang_market_request(_YUSHANG_PATH, "")
        self.assertEqual(self.yushang_transfer.call_count, 2)

    def test_yushang_http_handler_accepts_exact_path_and_maps_errors(self):
        with TemporaryDirectory() as yushang_root:
            yushang_db = Path(yushang_root) / "breadth.sqlite"
            yushang_init_db(yushang_db)
            yushang_key = yushang_key_action(yushang_db, {"action": "create", "name": "qa", "scope": "write"})["api_key"]
            with YushangServer(0, yushang_db, [], lan=False) as yushang_server:
                yushang_thread = Thread(target=yushang_server.serve_forever, daemon=True)
                yushang_thread.start()
                yushang_http = HTTPConnection("127.0.0.1", yushang_server.server_port, timeout=4)

                def yushang_get(yushang_path):
                    yushang_http.request("GET", yushang_path, headers={"X-API-Key": yushang_key})
                    with yushang_http.getresponse() as yushang_reply:
                        return yushang_reply.status, json.load(yushang_reply)

                try:
                    for yushang_path, yushang_status in ((_YUSHANG_PATH + "/", 404), (_YUSHANG_PATH + "?scope=all", 400),
                                                         (_YUSHANG_PATH + "?%GG", 400)):
                        self.assertEqual(yushang_get(yushang_path)[0], yushang_status)
                    self.yushang_transfer.assert_not_called()

                    self.yushang_transfer.side_effect = [RuntimeError("upstream timeout"), _yushang_page()]
                    self.assertEqual(yushang_get(_YUSHANG_PATH), (503, {"error": "upstream data unavailable"}))
                    yushang_status, yushang_payload = yushang_get(_YUSHANG_PATH)
                    self.assertEqual(yushang_status, 200)
                    self.assertEqual(yushang_payload["total"], 5201)
                finally:
                    yushang_http.close()
                    yushang_server.shutdown()
                    yushang_thread.join(2)

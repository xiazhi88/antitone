"""Offline unit tests for local signal rules (all reports are test fixtures)."""
from __future__ import annotations

import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import yushang_signals as yushang_signals
from yushang_signals import yushang_signal_ingest, yushang_signal_init, yushang_signal_request


_YUSHANG_PATH = "/v1/signals/rules"
_YUSHANG_NOW = datetime(2026, 6, 1, 2, 1, tzinfo=timezone.utc)


class YushangSignalTests(unittest.TestCase):
    def setUp(self):
        yushang_temp = tempfile.TemporaryDirectory()
        self.addCleanup(yushang_temp.cleanup)
        self.yushang_db = Path(yushang_temp.name) / "signals.sqlite3"
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            yushang_conn.execute("BEGIN IMMEDIATE")
            yushang_signal_init(conn=yushang_conn)
        self.yushang_clock = self.enter_yushang_clock()

    def enter_yushang_clock(self):
        yushang_mock = patch.object(yushang_signals, "_yushang_now", return_value=_YUSHANG_NOW)
        self.addCleanup(yushang_mock.stop)
        return yushang_mock.start()

    def yushang_request(self, yushang_method="GET", yushang_path=_YUSHANG_PATH, yushang_query="", yushang_body=None):
        return yushang_signal_request(db_path=self.yushang_db, method=yushang_method, path=yushang_path,
                                      query=yushang_query, body=yushang_body)

    def yushang_create(self, **yushang_overrides):
        return self.yushang_request("POST", yushang_body={"name": "测试预警", "cooldown_min": 0, **yushang_overrides})["id"]

    def yushang_item(self, yushang_id="news-1", **yushang_fields):
        return {"id": yushang_id, "title": "港口发布新公告 / RSS Bulletin", "story_id": "story-" + yushang_id,
                "source": {"name": "测试资讯源", "url": f"https://example.test/{yushang_id}"},
                "published_at": (self.yushang_clock.return_value - timedelta(minutes=1)).isoformat(),
                **yushang_fields}

    def yushang_ingest(self, yushang_item):
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            yushang_conn.row_factory = sqlite3.Row
            yushang_conn.execute("BEGIN IMMEDIATE")
            return yushang_signal_ingest(conn=yushang_conn, item=yushang_item)

    def yushang_hits(self, yushang_query=""):
        return self.yushang_request(yushang_path=_YUSHANG_PATH + "/hits", yushang_query=yushang_query)["hits"]

    def test_crud_uses_desktop_response_shape_and_persists(self):
        self.assertEqual(self.yushang_request(), {"rules": []})
        self.assertEqual(self.yushang_hits(), [])
        yushang_report = {"hit_rate": 0.3, "t_stat": None, "n": 20}
        yushang_created = self.yushang_request("POST", yushang_body={"name": " 桌面规则 ", "window": "3d",
            "min_imp": 3, "direction": "up", "min_conf": 0, "sessions": [], "cooldown_min": 10,
            "daily_max": 5, "source_report": yushang_report})
        yushang_id = yushang_created["id"]
        self.assertEqual(yushang_created, {"id": yushang_id, "name": "桌面规则"})
        yushang_url = f"{_YUSHANG_PATH}/{yushang_id}"
        self.assertEqual(self.yushang_request("PATCH", yushang_url, yushang_body={"enabled": False, "name": "新名称"}),
                         {"id": yushang_id, "enabled": False})
        self.assertEqual(self.yushang_ingest(self.yushang_item(importance=5, sentiment=0.8)), 0)
        self.assertEqual(self.yushang_request()["rules"], [{"id": yushang_id, "name": "新名称", "window": "3d",
            "min_imp": 3, "direction": "up", "min_conf": 0, "sessions": [], "cooldown_min": 10,
            "daily_max": 5, "enabled": False, "source_report": yushang_report, "keywords": []}])
        self.yushang_request("PATCH", yushang_url, yushang_body={"enabled": True})
        self.assertEqual(self.yushang_ingest(self.yushang_item(importance=5, sentiment=0.8)), 1)
        self.assertEqual(self.yushang_hits()[0]["rule"], "新名称")
        self.assertEqual(self.yushang_request("DELETE", yushang_url), {"deleted": yushang_id})
        self.assertEqual(self.yushang_hits(), [])
        self.assertIsNone(self.yushang_request("DELETE", yushang_url))
        self.assertGreater(self.yushang_create(), yushang_id)

    def test_title_only_rule_leaves_missing_annotations_and_ticker_null(self):
        self.yushang_create()
        self.yushang_create(min_imp=0, direction="up")
        self.yushang_create(min_imp=0, min_conf=0.1)
        self.yushang_create(min_imp=0, keywords=["相反条件"])
        yushang_rule = self.yushang_create(name="中性标题提醒", min_imp=0, keywords=["bulletin", "另一关键词"])
        self.assertEqual(self.yushang_ingest(self.yushang_item()), 1)
        yushang_hit, = self.yushang_hits()
        self.assertEqual(yushang_hit["rule_id"], yushang_rule)
        self.assertEqual(yushang_hit["title"], "港口发布新公告 / RSS Bulletin")
        self.assertEqual(yushang_hit["session"], "intra")
        self.assertEqual(yushang_hit["source"], self.yushang_item()["source"])
        for yushang_key in ("direction", "confidence", "importance", "price_at", "sentiment", "ticker"):
            self.assertIsNone(yushang_hit[yushang_key])

    def test_real_annotations_and_all_conditions(self):
        yushang_id = self.yushang_create(window="30m", direction="down", min_imp=4,
                                         min_conf=0.7, sessions=["intra"], keywords=["港口"])
        yushang_full = self.yushang_item(importance=4, sentiment=-0.6, direction_confidence=0.7,
                                         tickers=["000001", {"code": "000001"}, "600000"])
        for yushang_changes in ({"importance": 3.9}, {"importance": True}, {"sentiment": 0},
                {"sentiment": "-0.6"}, {"sentiment": float("nan")}, {"sentiment": 0.6},
                {"title": "无匹配"}, {"direction_confidence": None}, {"direction_confidence": 0.69},
                {"pending_annotation": True}, {"published_at": "2026-06-01T09:29:59+08:00"}):
            with self.subTest(yushang_changes=yushang_changes):
                self.assertEqual(self.yushang_ingest({**yushang_full, **yushang_changes}), 0)
        self.assertEqual(self.yushang_ingest(yushang_full), 2)
        yushang_hits = self.yushang_hits()
        self.assertEqual({yushang_hit["ticker"] for yushang_hit in yushang_hits}, {"000001", "600000"})
        for yushang_hit in yushang_hits:
            self.assertEqual((yushang_hit["rule_id"], yushang_hit["direction"], yushang_hit["importance"],
                              yushang_hit["confidence"]), (yushang_id, -1, 4, 0.7))

    def test_zero_real_sentiment_is_not_a_bearish_or_bullish_match(self):
        self.yushang_create(direction="up")
        self.yushang_create(direction="down")
        yushang_all = self.yushang_create(direction="all")
        self.assertEqual(self.yushang_ingest(self.yushang_item(importance=4, sentiment=0)), 1)
        yushang_hit, = self.yushang_hits()
        self.assertEqual((yushang_hit["rule_id"], yushang_hit["direction"], yushang_hit["sentiment"]), (yushang_all, 0, 0))

    def test_deduplicates_repeated_news_and_cross_source_story(self):
        self.yushang_create(min_imp=0)
        self.yushang_create(min_imp=0)
        yushang_first = self.yushang_item(story_id="shared-story")
        self.assertEqual(self.yushang_ingest(yushang_first), 2)
        self.assertEqual(self.yushang_ingest({**yushang_first, "story_id": "reassigned-story"}), 0)
        self.assertEqual(self.yushang_ingest(self.yushang_item("news-2", story_id="shared-story")), 0)
        self.assertEqual(self.yushang_ingest(self.yushang_item("news-3")), 2)
        self.assertEqual(len(self.yushang_hits()), 4)

    def test_per_ticker_cooldown_exact_boundary_and_daily_cap(self):
        self.yushang_create(min_imp=0, cooldown_min=10, daily_max=3)
        self.assertEqual(self.yushang_ingest(self.yushang_item(tickers=["600000"])), 1)
        self.yushang_clock.return_value = _YUSHANG_NOW + timedelta(minutes=9, seconds=59)
        self.assertEqual(self.yushang_ingest(self.yushang_item("news-2", tickers=["600000", "000001"])), 1)
        self.yushang_clock.return_value += timedelta(seconds=1)
        self.assertEqual(self.yushang_ingest(self.yushang_item("news-3", tickers=["600000", "000002", "000003"])), 1)
        self.assertEqual({yushang_hit["event_id"] for yushang_hit in self.yushang_hits()}, {"news-1", "news-2", "news-3"})
        self.assertEqual(self.yushang_ingest(self.yushang_item("news-4", tickers=["000004"])), 0)
        self.yushang_clock.return_value = _YUSHANG_NOW.replace(hour=0, minute=0) + timedelta(days=1)
        self.assertEqual(self.yushang_ingest(self.yushang_item("news-5", tickers=["000004"])), 1)

    def test_publication_window_and_hit_query_use_different_times(self):
        self.yushang_create(min_imp=0, window="30m")
        for yushang_invalid in (None, "2026-06-01T02:00:00", "2026-06-01T02:01:01Z",
                                  "2026-06-01T01:30:59.999999Z", "2026-06-01T00:30:00+00:99"):
            self.assertEqual(self.yushang_ingest(self.yushang_item(published_at=yushang_invalid)), 0)
        self.assertEqual(self.yushang_ingest(self.yushang_item(published_at="2026-06-01T09:31:00.0+08:00")), 1)
        self.yushang_clock.return_value += timedelta(minutes=60)
        self.assertEqual(self.yushang_ingest(self.yushang_item("news-2")), 1)
        yushang_new, yushang_old = self.yushang_hits("since_minutes=75")
        self.assertEqual((yushang_new["event_id"], yushang_old["event_id"]), ("news-2", "news-1"))
        self.assertEqual(yushang_old["published_at"], "2026-06-01T01:31:00.000000Z")
        self.assertEqual(yushang_old["triggered_at"], "2026-06-01T02:01:00.000000Z")
        self.assertEqual(self.yushang_hits("since_minutes=5"), [yushang_new])
        self.assertEqual(self.yushang_hits("since_minutes=60"), [yushang_new, yushang_old])
        self.assertEqual(self.yushang_hits("since_minutes=0"), [yushang_new])

    def test_rule_quota_counts_paused_rules_and_reads_do_not_create_db(self):
        for yushang_index in range(20):
            self.yushang_create(name=f"规则 {yushang_index}", enabled=False)
        with self.assertRaises(ValueError):
            self.yushang_create()
        self.assertEqual(len(self.yushang_request()["rules"]), 20)
        self.yushang_request("DELETE", f"{_YUSHANG_PATH}/1")
        self.assertEqual(self.yushang_create(), 21)
        yushang_missing = self.yushang_db.with_name("missing.sqlite3")
        with self.assertRaises(sqlite3.OperationalError):
            yushang_signal_request(yushang_missing, "GET", _YUSHANG_PATH, "", None)
        self.assertFalse(yushang_missing.exists())

    def test_newest_100_hits_with_stable_tie_order(self):
        self.yushang_create(min_imp=0, daily_max=120)
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            yushang_conn.execute("BEGIN IMMEDIATE")
            for yushang_index in range(102):
                self.assertEqual(yushang_signal_ingest(yushang_conn, self.yushang_item(f"news-{yushang_index}")), 1)
        yushang_hits = self.yushang_hits()
        self.assertEqual(len(yushang_hits), 100)
        self.assertEqual([yushang_hit["event_id"] for yushang_hit in yushang_hits],
                         [f"news-{yushang_index}" for yushang_index in range(101, 1, -1)])

    def test_init_and_ingest_never_commit_caller_transaction(self):
        with closing(sqlite3.connect(":memory:")) as yushang_conn:
            yushang_conn.execute("BEGIN IMMEDIATE")
            yushang_conn.execute("CREATE TABLE article_test (id INTEGER PRIMARY KEY)")
            yushang_signal_init(yushang_conn)
            yushang_signal_init(yushang_conn)
            self.assertTrue(yushang_conn.in_transaction)
            yushang_conn.rollback()
            self.assertEqual(yushang_conn.execute("SELECT name FROM sqlite_master").fetchall(), [])
        self.yushang_create(min_imp=0)
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn:
            yushang_conn.execute("BEGIN IMMEDIATE")
            self.assertEqual(yushang_signal_ingest(yushang_conn, self.yushang_item()), 1)
            self.assertTrue(yushang_conn.in_transaction)
            yushang_conn.rollback()
        self.assertEqual(self.yushang_hits(), [])

    def test_alert_failure_isolated_by_caller_savepoint(self):
        self.yushang_create(min_imp=0)
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            yushang_conn.execute("BEGIN IMMEDIATE")
            yushang_conn.execute("CREATE TABLE article_test (id TEXT PRIMARY KEY)")
            yushang_conn.execute("""CREATE TRIGGER fail_alert BEFORE INSERT ON yushang_signal_hits
                WHEN NEW.yushang_ticker = '600001' BEGIN SELECT RAISE(ABORT, 'test'); END""")
            yushang_conn.execute("INSERT INTO article_test VALUES ('news-1')")
            yushang_conn.execute("SAVEPOINT alert_evaluation")
            with self.assertRaises(sqlite3.IntegrityError):
                yushang_signal_ingest(yushang_conn, self.yushang_item(tickers=["600000", "600001"]))
            yushang_conn.execute("ROLLBACK TO alert_evaluation")
            yushang_conn.execute("RELEASE alert_evaluation")
        self.assertEqual(self.yushang_hits(), [])
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn:
            self.assertEqual(yushang_conn.execute("SELECT id FROM article_test").fetchall(), [("news-1",)])

    def test_invalid_request_and_unsupported_paths(self):
        yushang_id = self.yushang_create()
        for yushang_body in (None, {"name": ""}, {"direction": "neutral"}, {"min_imp": True},
                {"enabled": "false"}, {"window": "15m"}, {"min_conf": float("inf")}, {"sessions": ["noon"]},
                {"keywords": [""]}, {"source_report": {"x": float("nan")}}, {"unknown": True}):
            with self.subTest(yushang_body=yushang_body), self.assertRaises(ValueError):
                self.yushang_request("POST", yushang_body=yushang_body)
        with self.assertRaises(ValueError):
            self.yushang_request("PATCH", f"{_YUSHANG_PATH}/{yushang_id}", yushang_body={"enabled": 0})
        for yushang_query in ("since_minutes=", "since_minutes=1.1", "foo=5", "since_minutes=5&since_minutes=10"):
            with self.assertRaises(ValueError):
                self.yushang_hits(yushang_query)
        for yushang_path in ("/v1/news", _YUSHANG_PATH + "/new", _YUSHANG_PATH + "/1/extra", _YUSHANG_PATH + "/"):
            self.assertIsNone(self.yushang_request("POST", yushang_path))
        self.assertIsNone(self.yushang_request("POST", _YUSHANG_PATH + "/hits"))
        self.assertEqual(len(self.yushang_request()["rules"]), 1)
        self.assertIs(self.yushang_request()["rules"][0]["enabled"], True)


if __name__ == "__main__":
    unittest.main()

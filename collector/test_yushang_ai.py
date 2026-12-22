"""Isolated AI contract tests: temporary SQLite and an ephemeral loopback service."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import yushang_ai as ai
from yushang_collector import yushang_init_db

_YUSHANG_SENTINEL = "fixture-key-not-for-production"
_YUSHANG_SECRET_NEW = "separate-fixture-key-for-new-address"
_YUSHANG_SAMPLE = {"importance": 4, "sentiment": 0.25, "summary": "公司公告拟回购。",
                   "tickers": ["000001", "000001"], "sectors": ["银行"],
                   "confidence": 0.8, "keywords": ["回购", "回购", "公告"]}


class YushangFixtureHandler(BaseHTTPRequestHandler):
    def log_message(self, *yushang_ignored):
        pass

    def do_POST(self):
        yushang_request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.yushang_requests.append((self.path, self.headers.get("Authorization"), yushang_request))
        self.server.yushang_entered.set()
        if not self.server.yushang_release.wait(5):
            self.send_error(503)
            return
        self.send_response(self.server.yushang_code)
        if self.server.yushang_location:
            self.send_header("Location", self.server.yushang_location)
        yushang_content = self.server.yushang_content
        yushang_raw = json.dumps({"choices": [{"message": {"content": yushang_content}}]},
                                  ensure_ascii=False).encode()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(yushang_raw)))
        self.end_headers()
        try:
            self.wfile.write(yushang_raw)
        except OSError:
            pass  # The timeout test intentionally shuts down the connection.


class YushangAITest(unittest.TestCase):
    def setUp(self):
        yushang_dir = self._yushang_dir()
        self.yushang_db = Path(yushang_dir) / "fixture.sqlite3"
        yushang_init_db(self.yushang_db)
        self.yushang_stop = threading.Event()
        self.yushang_notifications = []
        self.yushang_app = ai.YushangAI(self.yushang_db, self.yushang_stop, self._yushang_result)
        self.yushang_http, self.yushang_address = self._yushang_server()
        self.yushang_clock = datetime(2026, 12, 12, 12, tzinfo=timezone.utc)
        yushang_patch = patch.object(ai, "_yushang_now", side_effect=lambda: self.yushang_clock)
        yushang_patch.start()
        self.addCleanup(yushang_patch.stop)
        self.addCleanup(self._yushang_shutdown)

    def _yushang_dir(self):
        yushang_dir = tempfile.TemporaryDirectory()
        self.addCleanup(yushang_dir.cleanup)
        return yushang_dir.name

    def _yushang_server(self):
        yushang_http = ThreadingHTTPServer(("127.0.0.1", 0), YushangFixtureHandler)
        yushang_http.yushang_requests = []
        yushang_http.yushang_entered = threading.Event()
        yushang_http.yushang_release = threading.Event()
        yushang_http.yushang_release.set()
        yushang_http.yushang_code = 200
        yushang_http.yushang_location = ""
        yushang_http.yushang_content = json.dumps(_YUSHANG_SAMPLE)
        yushang_thread = threading.Thread(target=yushang_http.serve_forever, args=(0.02,), daemon=True)
        yushang_thread.start()
        self.addCleanup(yushang_http.server_close)
        self.addCleanup(yushang_thread.join, 5)
        self.addCleanup(yushang_http.shutdown)
        self.addCleanup(yushang_http.yushang_release.set)
        return yushang_http, f"http://127.0.0.1:{yushang_http.server_port}/v1"

    def _yushang_shutdown(self):
        self.yushang_http.yushang_release.set()
        self.yushang_stop.set()
        if self.yushang_app._yushang_thread is not None:
            self.yushang_app._yushang_thread.join(5)
            self.assertFalse(self.yushang_app._yushang_thread.is_alive())

    def _yushang_result(self, yushang_id, yushang_result):
        yushang_rows = self._yushang_sql("SELECT result FROM yushang_ai_results WHERE news_id=?", yushang_id)
        self.yushang_notifications.append((yushang_id, yushang_result, yushang_rows))

    def _yushang_sql(self, yushang_sql, *yushang_params):
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            return yushang_conn.execute(yushang_sql, yushang_params).fetchall()

    def _yushang_news(self, yushang_id, yushang_source="财经源"):
        self._yushang_sql("""INSERT INTO yushang_news(yushang_id,yushang_title,yushang_published_at,
            yushang_source_name,yushang_source_url,yushang_summary) VALUES(?,?,?,?,?,?)""",
            yushang_id, f"标题 {yushang_id}", "2026-12-12T10:00:00Z", yushang_source, "https://example.test/" + yushang_id, "订阅摘要")

    def _yushang_action(self, yushang_name, **yushang_fields):
        return self.yushang_app.action({"action": yushang_name, **yushang_fields})

    def _yushang_legacy_settings(self, **yushang_extra):
        return self._yushang_action("settings", **{
            "enabled": False, "auto_backfill": False, "global_limit": 1,
            "interval_seconds": 5, "daily_limit": 100, "max_tokens": 800, **yushang_extra,
        })

    def _yushang_settings(self, **yushang_extra):
        return self._yushang_legacy_settings(**{
            "base_url": self.yushang_address, "model": "fixture-model", "api_key": _YUSHANG_SENTINEL,
            **yushang_extra,
        })

    def _yushang_test(self):
        return self._yushang_action("test", title="新闻 {{summary}}", summary="真实摘要", prompt="模板 {{title}} / {{summary}}")

    def _yushang_advance(self, yushang_seconds=5):
        self.yushang_clock += timedelta(seconds=yushang_seconds)

    def _yushang_wait(self, yushang_predicate):
        yushang_deadline = time.monotonic() + 5
        while not yushang_predicate() and time.monotonic() < yushang_deadline:
            time.sleep(0.02)
        self.assertTrue(yushang_predicate(), self.yushang_app.state())

    def test_yushang_factory_upgrade_is_append_only_and_idempotent(self):
        self._yushang_legacy_settings()
        self._yushang_sql('UPDATE yushang_ai_prompts SET yushang_prompt=? WHERE yushang_version=1', ai._YUSHANG_LEGACY_PROMPT)
        self._yushang_news('queued')
        self._yushang_action('queue', id='queued')
        for _ in range(2):
            yushang_init_db(self.yushang_db)
        yushang_state = self.yushang_app.state()
        self.assertEqual(yushang_state['version'], 2)
        self.assertEqual(yushang_state['jobs'][0]['version'], 1)
        self.assertEqual([row['prompt'] for row in yushang_state['history']],
                         [ai.YUSHANG_DEFAULT_PROMPT, ai._YUSHANG_LEGACY_PROMPT])
        self._yushang_action('prompt', version=2, prompt='用户的自定义标注')
        yushang_init_db(self.yushang_db)
        self.assertEqual(self.yushang_app.state()['prompt'], '用户的自定义标注')

    def test_yushang_event_date_requires_explicit_year_and_different_day(self):
        yushang_news = {'title': '12月11日发布', 'text': '计划2027年1月2日执行，2026年12月11日发布',
                        'published_at': '2026-12-10T17:00:00Z'}
        for yushang_date in ('2025-12-11', '2026-12-11', '2026-02-31', '2027-01-12'):
            self.assertEqual(ai._yushang_event_date(yushang_date, yushang_news), '')
        self.assertEqual(ai._yushang_event_date('2027-01-02', yushang_news), '2027-01-02')

    def _yushang_v3_fixture(self):
        return dict(id=1, title_zh='测试公告', summary='主体拟回购。', keywords='回购,公司,公告',
                    importance=3, sentiment=0.2, sentiment_strength=1, content_type='announcement',
                    region='CN', certainty='plan', event_date='2025-12-11', event_type='event.buyback',
                    story_title='甲公司回购', story_digest='甲公司拟回购。', spillover_chain=[],
                    taxonomy_codes=['topic.corporate','sector.technology','sector.made_up'],
                    themes=[dict(code='theme.robot',confidence=0.3),dict(code='theme.fake',confidence=1)],
                    instruments=[dict(role='analyst', market_code='market.cn_equity',symbol='600030'),
                                 dict(role='subject', market_code='market.cn_equity',symbol='000001',exchange='XSHE')])

    def test_yushang_process_news_protocols_and_suggestions(self):
        for yushang_protocol in ('openai_chat', 'openai_responses', 'vllm_chat'):
            yushang_call = dict(name='process_news',arguments=json.dumps({'items':[self._yushang_v3_fixture()]}))
            yushang_response = (dict(output=[dict(type='function_call',**yushang_call)]) if yushang_protocol=='openai_responses'
                                else dict(choices=[dict(message=dict(tool_calls=[dict(function=yushang_call)]))]))
            yushang_target = ai._YushangEndpoint('https://api.deepseek.com/v1', 'deepseek-flash', yushang_protocol, 12, _YUSHANG_SENTINEL)
            with patch.object(ai, '_yushang_request', return_value=yushang_response) as yushang_send:
                yushang_result = ai._yushang_call(yushang_target, ai._YushangUsage(),
                    {'yushang_max_tokens':800,'yushang_temperature':0.2}, ai.YUSHANG_DEFAULT_PROMPT,
                    '测试公告', '12月11日', (_YUSHANG_SENTINEL,), '2026-12-11T00:00:00Z')
                yushang_body = yushang_send.call_args.args[1]
                self.assertEqual(yushang_send.call_count, 1)
                self.assertEqual(yushang_body['tool_choice'], 'required')
                if yushang_protocol=='openai_responses':
                    self.assertEqual(yushang_body['tools'][0]['name'], 'process_news')
                else:
                    self.assertEqual(yushang_body['thinking']['type'], 'disabled')
                    self.assertEqual(yushang_body['tools'][0]['function']['name'], 'process_news')
                self.assertEqual(yushang_result['tickers'],['000001'])
                self.assertEqual(yushang_result['sectors'],['科技'])
                self.assertEqual(yushang_result['event_date'],'')
                self.assertEqual(yushang_result['themes'],[])
                self.assertEqual(yushang_result['event_type'],'event.buyback')

    def test_yushang_process_news_rejects_invalid_results_and_sensitive_fields(self):
        yushang_row = self._yushang_v3_fixture()
        for yushang_items in ([],[yushang_row,yushang_row],[dict(yushang_row,id=True)],
                              [dict(yushang_row,id=2)],[dict(yushang_row,region='INVALID')],
                              [dict(yushang_row,finance_relevance=5)]):
            with self.assertRaises(ValueError):
                ai._yushang_result(json.dumps({'items':yushang_items}),yushang_v3=True)
        self._yushang_settings()
        self.yushang_http.yushang_content = json.dumps({'items':[dict(yushang_row,story_digest=_YUSHANG_SENTINEL)]})
        with self.assertRaisesRegex(ValueError,'敏感内容'):
            self._yushang_action('test', title='测试',prompt=ai.YUSHANG_DEFAULT_PROMPT)
        self.assertNotIn(_YUSHANG_SENTINEL,json.dumps(self.yushang_app.state()))

    def test_defaults_and_input_validation(self):
        yushang_state = self.yushang_app.state()
        self.assertEqual(set(yushang_state), set((
            "enabled auto_backfill coverage base_url model has_key key_storage temperature max_tokens interval_seconds "
            "daily_limit prompt default_prompt version history pending failed done today_calls jobs models bindings logs scheduler"
        ).split()))
        self.assertEqual(yushang_state['models'], [])
        self.assertEqual(yushang_state['logs'], [])
        self.assertEqual(set(yushang_state['bindings']), {'annotation', 'backfill'})
        for yushang_binding in yushang_state['bindings'].values():
            self.assertEqual(yushang_binding['model_ids'], [])
        self.assertIs(yushang_state["enabled"], True)
        self.assertIs(yushang_state["auto_backfill"], True)
        self.assertFalse(yushang_state["has_key"])
        self.assertEqual((yushang_state["temperature"], yushang_state["max_tokens"], yushang_state["interval_seconds"],
                          yushang_state["daily_limit"], yushang_state["version"]), (0.2, 8192, 0, 0, 1))
        self.assertEqual(yushang_state['coverage'], dict(total=0, annotated=0, missing=0, backfill_pending=0, retrying=0))
        self.assertEqual({yushang_key: yushang_state['scheduler'][yushang_key] for yushang_key in (
            'concurrency_max', 'global_limit', 'interval_min', 'active', 'defaults', 'daily_limit_max',
            'max_tokens_max', 'backfill_max',
        )}, {
            'concurrency_max': 128, 'global_limit': 16, 'interval_min': 0, 'active': 0,
            'defaults': dict(enabled=True, auto_backfill=True, global_limit=16, concurrency=8,
                             max_tokens=8192, daily_limit=0, interval_seconds=0),
            'daily_limit_max': 2147483647, 'max_tokens_max': 1048576, 'backfill_max': 10000,
        })
        for yushang_settings in ({"temperature": True}, {"temperature": float("nan")},
                                 {"api_key": "abc\r\nInjected: x"}, {"api_key": "", "clear_key": "true"}):
            with self.subTest(yushang_settings=yushang_settings), self.assertRaises(ValueError):
                self._yushang_settings(**yushang_settings)
        self.assertEqual(self.yushang_app.state(), yushang_state)
        self.assertFalse(self.yushang_app.state()["has_key"])
        self.assertEqual(self.yushang_http.yushang_requests, [])

    def test_yushang_settings_boundaries_and_partial_updates(self):
        self._yushang_legacy_settings()
        for yushang_field, yushang_valid, yushang_invalid in (
            ('daily_limit', (0, 1, 2147483647), (-1, 2147483648)),
            ('interval_seconds', (0, 1, 2, 3, 4, 3600), (-1, 3601)),
            ('max_tokens', (0, 256, 4097, 1048576), (-1, 1, 255, 1048577)),
            ('global_limit', (1, 128), (0, 129)),
        ):
            for yushang_value in yushang_valid:
                with self.subTest(field=yushang_field, value=yushang_value):
                    yushang_expected = self.yushang_app.state()
                    yushang_target = yushang_expected['scheduler'] if yushang_field == 'global_limit' else yushang_expected
                    yushang_target[yushang_field] = yushang_value
                    self.assertTrue(self._yushang_action('settings', **{yushang_field: yushang_value})['ok'])
                    self.assertEqual(self.yushang_app.state(), yushang_expected)
            for yushang_value in (*yushang_invalid, False, True, 1.5, '1', None):
                with self.subTest(field=yushang_field, value=yushang_value):
                    yushang_prior = self.yushang_app.state()
                    with self.assertRaises(ValueError):
                        self._yushang_action('settings', **{yushang_field: yushang_value})
                    self.assertEqual(self.yushang_app.state(), yushang_prior)
        yushang_prior = self.yushang_app.state()
        for yushang_field in ('enabled', 'auto_backfill', 'apply_model_concurrency'):
            for yushang_value in (0, 1, 'true', None):
                with self.subTest(field=yushang_field, value=yushang_value):
                    with self.assertRaises(ValueError):
                        self._yushang_action('settings', **{yushang_field: yushang_value})
                    self.assertEqual(self.yushang_app.state(), yushang_prior)
        self.assertEqual(self.yushang_http.yushang_requests, [])

    def test_yushang_zero_disables_both_call_limits_without_resetting_usage(self):
        self._yushang_settings(daily_limit=2, interval_seconds=5)
        self.assertIn('result', self._yushang_test())
        with self.assertRaisesRegex(ValueError, '间隔'):
            self._yushang_test()
        self._yushang_action('settings', interval_seconds=0)
        self.assertIn('result', self._yushang_test())
        with self.assertRaisesRegex(ValueError, '额度'):
            self._yushang_test()
        self.assertEqual(len(self.yushang_http.yushang_requests), 2)
        self._yushang_action('settings', daily_limit=0)
        self.assertIn('result', self._yushang_test())
        self.assertIn('result', self._yushang_test())
        self.assertEqual(len(self.yushang_http.yushang_requests), 4)
        yushang_state = self.yushang_app.state()
        self.assertEqual((yushang_state['today_calls'], yushang_state['daily_limit'], yushang_state['interval_seconds']),
                         (4, 0, 0))

    def test_yushang_manual_backfill_limit_is_inclusive_and_keeps_the_remaining_item(self):
        self._yushang_legacy_settings()
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            yushang_conn.executemany('''INSERT INTO yushang_news(yushang_id,yushang_title,yushang_published_at,
                yushang_source_name,yushang_source_url,yushang_summary) VALUES(?,?,?,?,?,?)''',
                ((f'history-{yushang_index}', '历史报道', '2026-12-12T10:00:00Z', '隔离源',
                  f'https://example.test/history-{yushang_index}', '') for yushang_index in range(10001)))
        self._yushang_action('settings', enabled=True)
        for yushang_limit in (0, 10001, True, 1.5, '1', None):
            with self.subTest(limit=yushang_limit), self.assertRaises(ValueError):
                self._yushang_action('backfill', limit=yushang_limit)
        self.assertEqual(self.yushang_app.state()['pending'], 0)
        self.assertEqual(self._yushang_action('backfill', limit=10000), {'ok': True, 'queued': 10000})
        self.assertEqual(self.yushang_app.state()['coverage'],
                         dict(total=10001, annotated=0, missing=10001, backfill_pending=10000, retrying=0))
        self.assertEqual(self._yushang_action('backfill', limit=1), {'ok': True, 'queued': 1})
        self.assertEqual(self._yushang_action('backfill', limit=1), {'ok': True, 'queued': 0})
        self.assertEqual(self.yushang_http.yushang_requests, [])

    def test_prompt_history_preview_does_not_persist_content(self):
        self._yushang_settings()
        self.assertEqual(self._yushang_action("prompt", version=1, prompt="生产版本 {{title}}"), {"ok": True, "version": 2})
        with self.assertRaisesRegex(ValueError, "版本"):
            self._yushang_action("prompt", version=1, prompt="过期版本")
        with self.assertRaisesRegex(ValueError, "密钥"):
            self._yushang_action("prompt", version=2, prompt=_YUSHANG_SENTINEL)
        yushang_result = self._yushang_test()["result"]
        self.assertEqual(yushang_result["tickers"], ["000001"])
        self.assertEqual(yushang_result["keywords"], ["回购", "公告"])
        self.assertEqual(yushang_result["confidence"], 0.8)
        self.assertEqual(yushang_result["direction_confidence"], 0.8)
        yushang_path, yushang_auth, yushang_request = self.yushang_http.yushang_requests[0]
        self.assertEqual(yushang_path, "/v1/chat/completions")
        self.assertEqual(yushang_auth, "Bearer " + _YUSHANG_SENTINEL)
        self.assertEqual(yushang_request["model"], "fixture-model")
        self.assertIn("固定字段", yushang_request["messages"][0]["content"])
        yushang_user = json.loads(yushang_request["messages"][1]["content"])
        self.assertEqual(yushang_user["instruction"], "模板 新闻 {{summary}} / 真实摘要")
        self.assertEqual(yushang_user["news"], {"title": "新闻 {{summary}}", "summary": "真实摘要"})
        yushang_state = self.yushang_app.state()
        self.assertEqual([yushang_entry["version"] for yushang_entry in yushang_state["history"]], [2, 1])
        self.assertEqual(yushang_state["today_calls"], 1)
        self.assertEqual(yushang_state["jobs"], [])
        self.assertEqual(self._yushang_sql("SELECT * FROM yushang_ai_results"), [])
        self.assertNotIn("真实摘要".encode(), self.yushang_db.read_bytes())

    def test_validation_no_redirect_proxy_or_key_reuse(self):
        for yushang_invalid in ("http://example.test/v1", "http://192.168.0.1/v1", "https://x.test/?k=1",
                                "https://user:secret@x.test/v1", "http://127.0.0.1:0/v1", "https://x.test/%2e%2e/v1",
                                "https://a.test/v1#secret", "ftp://127.0.0.1/v1"):
            with self.subTest(yushang_invalid=yushang_invalid), self.assertRaises(ValueError):
                self._yushang_settings(base_url=yushang_invalid)
        yushang_other, yushang_address = self._yushang_server()
        self._yushang_settings()
        self.yushang_http.yushang_code = 307
        self.yushang_http.yushang_location = yushang_address
        with patch.dict(os.environ, {"http_proxy": yushang_address, "HTTP_PROXY": yushang_address, "no_proxy": "", "NO_PROXY": ""}):
            with self.assertRaisesRegex(ValueError, "重定向"):
                self._yushang_test()
        self.assertEqual(yushang_other.yushang_requests, [])
        self.assertEqual(len(self.yushang_http.yushang_requests), 1)
        self._yushang_advance()
        self.assertFalse(self._yushang_action("settings", base_url=yushang_address, api_key="")["has_key"])
        with self.assertRaisesRegex(ValueError, "密钥"):
            self._yushang_test()
        self.assertEqual(yushang_other.yushang_requests, [])
        self._yushang_action("settings", api_key=_YUSHANG_SECRET_NEW)
        self.assertTrue(self._yushang_action("settings", api_key="")["has_key"])
        self._yushang_test()
        self.assertEqual(yushang_other.yushang_requests[0][1], "Bearer " + _YUSHANG_SECRET_NEW)
        self._yushang_action("settings", clear_key=True)
        self.assertFalse(self.yushang_app.state()["has_key"])
        self.assertNotIn(_YUSHANG_SENTINEL.encode(), self.yushang_db.read_bytes())
        self.assertNotIn(_YUSHANG_SECRET_NEW, json.dumps(self.yushang_app.state()))

    def test_failed_job_retry_budget_restart_and_committed_callback(self):
        self._yushang_news("single")
        self._yushang_settings(daily_limit=2)
        self.yushang_http.yushang_code = 502
        self.assertEqual(self._yushang_action("queue", id="single")["queued"], 1)
        self.assertEqual(self._yushang_action("queue", id="single")["queued"], 0)
        self.yushang_app.start()
        self.yushang_app.start()
        self._yushang_wait(lambda: self.yushang_app.state()["failed"] == 1
                           and self.yushang_app.state()['scheduler']['active'] == 0)
        self.assertEqual(self.yushang_app.state()["jobs"][0]["error"], "模型请求失败（HTTP 502）。")
        self.assertEqual(self.yushang_app.state()['coverage'],
                         dict(total=1, annotated=0, missing=1, backfill_pending=0, retrying=0))
        self.assertEqual(self.yushang_notifications, [])
        self.assertEqual(self._yushang_action("prompt", version=1, prompt="重试新版本")["version"], 2)
        self.assertEqual(self._yushang_action("retry", id="single")["queued"], 1)
        with self.assertRaisesRegex(ValueError, "间隔"):
            self._yushang_test()
        self.yushang_http.yushang_code = 200
        self._yushang_advance()
        self._yushang_wait(lambda: bool(self.yushang_notifications))
        yushang_id, yushang_result, yushang_stored = self.yushang_notifications[0]
        self.assertEqual(yushang_id, "single")
        self.assertEqual(json.loads(yushang_stored[0][0]), yushang_result)
        self.assertEqual(self.yushang_app.state()["jobs"][0]["version"], 2)
        self.assertEqual(self.yushang_app.state()["today_calls"], 2)
        self._yushang_advance()
        with self.assertRaisesRegex(ValueError, "额度"):
            self._yushang_test()
        self._yushang_shutdown()
        yushang_restarted = ai.YushangAI(self.yushang_db, threading.Event(), self._yushang_result)
        self.assertEqual(yushang_restarted.state()["today_calls"], 2)
        self.assertFalse(yushang_restarted.state()["has_key"])
        self.yushang_clock += timedelta(hours=12)
        yushang_restarted.action({"action": "settings", "api_key": _YUSHANG_SENTINEL})
        self.assertEqual(yushang_restarted.state()["today_calls"], 0)
        self.assertIn("result", yushang_restarted.action({"action": "test", "title": "新的一天", "prompt": "测试"}))
        self.assertEqual(yushang_restarted.state()["today_calls"], 1)

    def test_enabled_highwater_backfill_exact_source_and_cancel_inflight(self):
        self._yushang_legacy_settings()
        self._yushang_news("old-a", "Source A")
        self._yushang_news("old-b", "source a")
        self._yushang_news("old-c", "Source A")
        with self.assertRaisesRegex(ValueError, "启用"):
            self._yushang_action("backfill", limit=5)
        self._yushang_settings(enabled=True)
        self._yushang_news("new-auto", "Source B")
        self.yushang_http.yushang_release.clear()
        self.yushang_app.start()
        self.assertTrue(self.yushang_http.yushang_entered.wait(5))
        yushang_state = self.yushang_app.state()
        self.assertEqual([(yushang_job["id"], yushang_job["status"]) for yushang_job in yushang_state["jobs"]],
                         [("new-auto", "running")])
        self.assertEqual(yushang_state["today_calls"], 1)
        self.assertEqual(self._yushang_action("backfill", limit=5, source="Source A")["queued"], 2)
        self.assertEqual(self._yushang_action("backfill", limit=5, source="Source")["queued"], 0)
        self.assertEqual(self.yushang_app.state()['coverage'],
                         dict(total=4, annotated=0, missing=4, backfill_pending=2, retrying=0))
        self.assertEqual(self._yushang_action("cancel"), {"ok": True, "canceled": 2})
        self.assertEqual(self.yushang_app.state()["pending"], 1)
        self.assertEqual(self.yushang_app.state()['coverage'],
                         dict(total=4, annotated=0, missing=4, backfill_pending=0, retrying=0))
        self.yushang_http.yushang_release.set()
        self._yushang_wait(lambda: self.yushang_app.state()["done"] == 1)
        self.assertEqual([yushang_job["id"] for yushang_job in self.yushang_app.state()["jobs"]], ["new-auto"])
        self.assertEqual(self.yushang_app.state()['coverage'],
                         dict(total=4, annotated=1, missing=3, backfill_pending=0, retrying=0))
        self.assertEqual(self._yushang_action("backfill", limit=1, source="Source A")["queued"], 1)
        self.assertEqual({yushang_job["id"] for yushang_job in self.yushang_app.state()["jobs"]}, {"new-auto", "old-c"})
        self._yushang_action("settings", enabled=False)
        self._yushang_news("while-off")
        self._yushang_action("settings", enabled=True)
        self._yushang_action("settings", enabled=False)
        self.assertEqual(self._yushang_action("queue", id="old-c")["queued"], 0)  # Manually confirms a paused task.
        self._yushang_advance()
        self._yushang_wait(lambda: self.yushang_app.state()["done"] == 2)
        self.assertEqual(len(self.yushang_http.yushang_requests), 2)

    def test_invalid_or_sensitive_response_is_not_persisted_or_echoed(self):
        self._yushang_settings()
        for yushang_invalid in ({"tickers": [1]}, {"importance": True}, {"confidence": 2}, {"keywords": "新闻"},
                                {"summary": _YUSHANG_SENTINEL}):
            self.yushang_http.yushang_content = json.dumps({**_YUSHANG_SAMPLE, **yushang_invalid})
            with self.assertRaises(ValueError) as yushang_error:
                self._yushang_test()
            self.assertNotIn(_YUSHANG_SENTINEL, str(yushang_error.exception))
            self._yushang_advance()
        self.assertEqual(self.yushang_app.state()["today_calls"], 5)
        self.assertEqual(self._yushang_sql("SELECT * FROM yushang_ai_results"), [])

    def test_response_size_and_timeout_release_request_slot(self):
        self._yushang_settings()
        self.yushang_http.yushang_content = "x" * (256 * 1024 + 1)
        with self.assertRaisesRegex(ValueError, "过大"):
            self._yushang_test()
        self._yushang_advance()
        self.yushang_http.yushang_release.clear()
        with patch.object(ai, "_YUSHANG_TIMEOUT", 0.2):
            with self.assertRaisesRegex(ValueError, "超时"):
                self._yushang_test()
        self.yushang_http.yushang_release.set()
        self.yushang_http.yushang_content = json.dumps(_YUSHANG_SAMPLE)
        self._yushang_advance()
        self.assertIn("result", self._yushang_test())
        self.assertEqual(self.yushang_app.state()["today_calls"], 3)

    def test_interrupted_job_recovered_as_failed(self):
        self._yushang_legacy_settings()
        self._yushang_news("interrupted")
        self._yushang_action("queue", id="interrupted")
        self._yushang_sql("UPDATE yushang_ai_jobs SET yushang_status='running'")
        yushang_restarted = ai.YushangAI(self.yushang_db, threading.Event(), self._yushang_result)
        self.assertEqual(yushang_restarted.state()["failed"], 1)
        self.assertIn("中断", yushang_restarted.state()["jobs"][0]["error"])
        self.assertEqual(yushang_restarted.action({"action": "retry", "id": "interrupted"})["queued"], 1)

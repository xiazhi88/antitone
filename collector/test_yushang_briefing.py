"""Briefings exercise real SQLite and AI accounting, with the transport entirely mocked."""
from contextlib import closing, ExitStack
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import socket
import sqlite3
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

import yushang_ai as yushang_ai_module
import yushang_briefing as yushang_module
from yushang_brief_agent import YUSHANG_VALIDATION_ERRORS
from yushang_briefing import YushangBriefing, yushang_briefing_request
from yushang_collector import yushang_init_db

_YUSHANG_KEY = 'fixture-sensitive-model-key'
_YUSHANG_URL = 'https://example.com/news?tracking=not-for-model'
_YUSHANG_DATE = '2026-12-13'
_YUSHANG_MARKDOWN = '## 本期判断\n\n报道提到测试公司披露新的订单。**仅凭公告尚难区分补库与真实增量。**'


_YUSHANG_DEEP_FINAL = {'final': {'transmission': [{'text': '若订单落实，影响可能先传至上游产能。', 'refs': ['N01']}],
    'counter': [{'text': '仅凭公告尚难区分补库与真实增量。', 'refs': ['N01']}],
    'watch': [{'text': '关注后续交付与需求能否互相验证。', 'refs': ['N01']}]}}


class YushangBriefingTest(unittest.TestCase):
    def setUp(self):
        yushang_dir = tempfile.TemporaryDirectory()
        self.addCleanup(yushang_dir.cleanup)
        self.yushang_db = Path(yushang_dir.name) / 'fixture.sqlite3'
        yushang_init_db(self.yushang_db)
        self.yushang_stop = threading.Event()
        self.yushang_workers = []
        self.yushang_release = threading.Event()
        self.addCleanup(self._yushang_stop_workers)
        self.yushang_at = datetime(2026, 12, 13, 7, 35, tzinfo=timezone(timedelta(hours=8)))
        self._yushang_patch(yushang_module, '_yushang_now', side_effect=lambda: self.yushang_at)
        self._yushang_patch(yushang_ai_module, '_yushang_now', side_effect=lambda: self.yushang_at.astimezone(timezone.utc))
        self._yushang_patch(yushang_ai_module.yushang_vault, 'yushang_backend', return_value='memory')
        self.yushang_no_socket = self._yushang_patch(socket.socket, 'connect', side_effect=AssertionError('network I/O'))
        self.addCleanup(self.yushang_no_socket.assert_not_called)
        self.yushang_transport = self._yushang_patch(yushang_ai_module, '_yushang_request', side_effect=self._yushang_reply)
        self.yushang_ai = yushang_ai_module.YushangAI(self.yushang_db, self.yushang_stop, lambda *_: None)
        self._yushang_public_ai('settings', enabled=False, auto_backfill=False, global_limit=1)
        self.yushang_app = self._yushang_app()

    def _yushang_patch(self, yushang_object, yushang_name, **yushang_kwargs):
        yushang_mock = self.enterContext(patch.object(yushang_object, yushang_name, **yushang_kwargs)) if hasattr(self, 'enterContext') else None
        if yushang_mock is None:  # Python 3.10
            yushang_patch = patch.object(yushang_object, yushang_name, **yushang_kwargs)
            self.addCleanup(yushang_patch.stop)
            yushang_mock = yushang_patch.start()
        return yushang_mock

    def _yushang_app(self, yushang_ai=None, *, yushang_sync=True, **yushang_options):
        yushang_app = YushangBriefing(self.yushang_db, yushang_ai or self.yushang_ai, self.yushang_stop, **yushang_options)
        if yushang_sync:
            yushang_app._yushang_dispatch = lambda yushang_work: yushang_app._yushang_run(*yushang_work)
        self.yushang_workers.append(yushang_app)
        return yushang_app

    def _yushang_stop_workers(self):
        self.yushang_release.set()
        self.yushang_stop.set()
        for yushang_app in self.yushang_workers:
            if yushang_app._yushang_thread is not None:
                yushang_app._yushang_thread.join(5)
                self.assertFalse(yushang_app._yushang_thread.is_alive())

    def _yushang_public_ai(self, yushang_action, **yushang_fields):
        return self.yushang_ai.action({'action': yushang_action, **yushang_fields})

    def _yushang_model(self, yushang_name='model-a', *, yushang_protocol='openai_chat', yushang_key=_YUSHANG_KEY,
                       yushang_enabled=True):
        return self._yushang_public_ai('model.save', name=yushang_name, base_url='https://model.example/v1',
            model=yushang_name, api_key=yushang_key, protocol=yushang_protocol, enabled=yushang_enabled,
            concurrency=1)['id']

    def _yushang_bind(self, *yushang_ids, yushang_strategy='single'):
        self._yushang_public_ai('binding', task='annotation', model_ids=list(yushang_ids), strategy=yushang_strategy)

    def _yushang_reply(self, yushang_endpoint, yushang_payload, yushang_content=_YUSHANG_MARKDOWN):
        if yushang_endpoint.yushang_protocol == 'openai_responses':
            return {'status': 'completed', 'output': [{'type': 'message', 'content': [{'type': 'output_text',
                'text': yushang_content}]}], 'usage': {'input_tokens': 42, 'output_tokens': 11}}
        return {'choices': [{'message': {'content': yushang_content}, 'finish_reason': 'stop'}],
                'usage': {'prompt_tokens': 42, 'completion_tokens': 11}}

    def _yushang_sql(self, yushang_sql, *yushang_params):
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            return yushang_conn.execute(yushang_sql, yushang_params).fetchall()

    def _yushang_news(self, yushang_id='article-1', yushang_at='2026-12-12T22:00:00Z', *, yushang_received=None,
                       yushang_title='测试公司披露新订单', yushang_url=_YUSHANG_URL, yushang_origin='s-fixture',
                       yushang_excerpt='公开订阅摘录：公司据公告新增订单。', yushang_story=None, yushang_source='某公开新闻源'):
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            yushang_seq = yushang_conn.execute('INSERT INTO yushang_news VALUES(NULL,?,?,?,?,?,?)',
                (yushang_id, yushang_title, yushang_at, yushang_source, yushang_url, yushang_excerpt)).lastrowid
            if yushang_origin is not None:
                yushang_conn.execute('INSERT INTO yushang_provenance VALUES(?,?,?,?)',
                    (yushang_seq, yushang_origin, 'zh', yushang_received or yushang_at))
            yushang_conn.execute('INSERT INTO yushang_story_members VALUES(?,?,NULL,NULL)',
                (yushang_seq, yushang_story or yushang_seq))
        return yushang_seq

    def _yushang_save(self, **yushang_changes):
        yushang_settings = self.yushang_app.state()['settings']
        for yushang_kind, yushang_value in yushang_changes.items():
            yushang_settings[yushang_kind].update(yushang_value)
        return self.yushang_app.action({'action': 'save', 'confirm': True, 'settings': yushang_settings})

    def _yushang_generate(self, yushang_kind='premarket', *, yushang_app=None):
        return (yushang_app or self.yushang_app).action({'action': 'generate', 'type': yushang_kind, 'confirm': True})

    def _yushang_get(self, yushang_query='', *, yushang_history=False):
        return yushang_briefing_request(self.yushang_db, '/v1/briefing' + ('/history' if yushang_history else ''), yushang_query)

    def _yushang_set_time(self, yushang_hour, yushang_minute, yushang_day=13, *, yushang_second=0):
        self.yushang_at = self.yushang_at.replace(day=yushang_day, hour=yushang_hour, minute=yushang_minute,
                                                  second=yushang_second)

    def test_yushang_defaults_validation_and_no_material(self):
        yushang_settings = self.yushang_app.state()['settings']
        self.assertEqual([v['time'] for v in yushang_settings.values()], ['07:40', '12:10', '16:10'])
        self.assertTrue(all(not v['enabled'] and v['model_id'] == '' for v in yushang_settings.values()))
        self.assertEqual(len({v['prompt'] for v in yushang_settings.values()}), 3)
        for yushang_body in ([], {'action': 'generate', 'type': 'premarket'},
                             {'action': 'generate', 'type': [], 'confirm': True},
                             {'action': 'generate', 'type': 'premarket', 'confirm': 1},
                             {'action': 'save', 'settings': {}, 'confirm': True}):
            with self.assertRaises(ValueError):
                self.yushang_app.action(yushang_body)
        with self.assertRaises(ValueError):
            self._yushang_save(premarket={'time': '7:40'})
        self._yushang_bind(self._yushang_model())
        with self.assertRaisesRegex(ValueError, '密钥') as yushang_error:
            self._yushang_save(premarket={'prompt': _YUSHANG_KEY})
        self.assertNotIn(_YUSHANG_KEY, str(yushang_error.exception))
        self._yushang_save(premarket={'enabled': True})
        yushang_started = self.yushang_at
        self._yushang_set_time(7, 40)
        self.yushang_app._yushang_tick(self.yushang_at, yushang_started)
        self.assertEqual(self.yushang_app.state()['items'][0]['status'], 'skipped')
        self.assertIsNone(self._yushang_get('type=premarket'))
        self.assertEqual(self._yushang_get(yushang_history=True), {'items': []})
        self.yushang_transport.assert_not_called()
        self.assertEqual(self.yushang_ai.state()['today_calls'], 0)

    def test_yushang_window_privacy_archive_and_legacy_get(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_set_time(7, 45)
        self._yushang_news('after-cutoff', '2026-12-12T23:41:00Z')
        self._yushang_news('bad-url', '2026-12-12T23:38:00Z', yushang_url='http://127.0.0.1/news')
        self._yushang_news('no-origin', yushang_origin=None)
        self._yushang_news('file-replay', yushang_origin='')
        self._yushang_news('before-window', '2026-12-11T23:39:59Z')
        self._yushang_news('received-later', yushang_received='2026-12-12T23:46:00Z')
        yushang_story = self._yushang_news('repost', '2026-12-12T22:10:00Z')
        self._yushang_news('article-trace', '2026-12-12T23:40:00.000000Z', yushang_story=yushang_story)
        self.assertTrue(self._yushang_generate()['queued'])
        yushang_outbound = self.yushang_transport.call_args.args[1]
        self.assertNotIn('tools', yushang_outbound)
        self.assertNotIn('response_format', yushang_outbound)
        self.assertIn('final-only', yushang_outbound['messages'][0]['content'])
        yushang_news = json.loads(yushang_outbound['messages'][1]['content'])['news']
        self.assertEqual(yushang_news, [{'id': 'N01', 'title': '测试公司披露新订单',
            'excerpt': '公开订阅摘录:公司据公告新增订单。', 'published_at': '2026-12-13T07:40:00+08:00'}])
        self.assertNotIn('某公开新闻源', str(yushang_outbound))
        self.assertNotIn('tracking', str(yushang_outbound))
        self.assertNotIn(_YUSHANG_KEY, str(yushang_outbound))
        self.assertNotIn('article-trace', str(yushang_outbound))
        yushang_record = self._yushang_get('type=premarket')
        self.assertEqual(set(yushang_record), {'type', 'date', 'text', 'generated_at'})
        self.assertEqual(self._yushang_get(), yushang_record)
        self.assertEqual(self._yushang_get('date=' + _YUSHANG_DATE), yushang_record)
        self.assertIn(_YUSHANG_MARKDOWN, yushang_record['text'])
        self.assertEqual(self.yushang_app.state()['items'][0]['evidence'][0]['id'], 'article-trace')
        self.assertEqual(yushang_record['date'], _YUSHANG_DATE)
        self.assertEqual(self.yushang_app.state()['items'][0]['evidence'][0]['url'], _YUSHANG_URL)
        self._yushang_set_time(0, 10, 14)
        self.assertIsNone(self._yushang_get('type=premarket'))
        self.assertEqual(self._yushang_get('latest=true'), yushang_record)
        self.assertEqual(self._yushang_get('limit=1&type=premarket', yushang_history=True), {'items': [yushang_record]})
        self.assertEqual(self._yushang_get('type=midday', yushang_history=True), {'items': []})
        self.assertEqual(self.yushang_transport.call_count, 1)

    def test_yushang_query_validation(self):
        for yushang_query in ('type=', 'type=flash', 'date=20261213', 'date=2026-02-30', 'date=2026-01-01&latest=true',
                              'latest=false', 'latest=True', 'latest=', 'latest=true&latest=true', 'limit=30',
                              'type=premarket&type=midday', 'date', 'type=%ff', 'type=%Z9', 'type=pre+market', 'a=x'):
            with self.subTest(query=yushang_query), self.assertRaises(ValueError):
                self._yushang_get(yushang_query)
        for yushang_query in ('limit=0', 'limit=101', 'limit=1.5', 'limit=01', 'limit=1&limit=2', 'type=', 'latest=true'):
            with self.subTest(query=yushang_query), self.assertRaises(ValueError):
                self._yushang_get(yushang_query, yushang_history=True)
        with patch.object(yushang_module, 'parse_qsl', side_effect=ValueError('strict empty query')) as yushang_parser:
            self.assertIsNone(self._yushang_get())
            self.assertEqual(self._yushang_get(yushang_history=True), {'items': []})
            yushang_parser.assert_not_called()
        self.assertEqual(self._yushang_get('limit=100', yushang_history=True), {'items': []})

    def test_yushang_schedule_no_catchup_no_second_attempt(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_news()
        yushang_started = self.yushang_at
        self._yushang_set_time(7, 40)
        self.yushang_app._yushang_tick(self.yushang_at, yushang_started)  # disabled
        self._yushang_save(premarket={'enabled': True, 'time': '07:41'}, midday={'enabled': True})
        self._yushang_set_time(7, 41, yushang_second=12)
        self.yushang_app._yushang_tick(self.yushang_at, self.yushang_at)  # started after due
        self._yushang_set_time(7, 42)
        self.yushang_app._yushang_tick(self.yushang_at, yushang_started)  # missed minute
        self._yushang_save(premarket={'time': '07:42'})
        self.yushang_app._yushang_tick(self.yushang_at, yushang_started)  # save at the due instant
        self.assertEqual(self.yushang_app.state()['items'], [])
        self.yushang_transport.assert_not_called()
        self._yushang_set_time(12, 10)
        self.yushang_transport.side_effect = ValueError('模型请求失败（HTTP 503）。')
        self.yushang_app._yushang_tick(self.yushang_at, yushang_started)
        self.yushang_app._yushang_tick(self.yushang_at, yushang_started)
        self.assertTrue(self.yushang_app.state()['items'][0]['call_reserved'])
        self.assertEqual(self.yushang_app.state()['items'][0]['status'], 'failed')
        self.assertFalse(self._yushang_generate('midday')['queued'])
        self.assertEqual(self.yushang_transport.call_count, 1)
        self.assertEqual(self._yushang_get(yushang_history=True), {'items': []})
        self._yushang_set_time(7, 42, 14)
        self._yushang_news('next-day', '2026-12-13T23:10:00Z')
        self.yushang_transport.side_effect = self._yushang_reply
        self.yushang_app._yushang_tick(self.yushang_at, yushang_started)
        self.assertEqual(self._yushang_get()['date'], '2026-12-14')
        self.assertEqual([v['date'] for v in self.yushang_app.state()['items']], ['2026-12-14', '2026-12-13'])
        self.assertEqual(self.yushang_transport.call_count, 2)

    def test_yushang_budget_interval_log_and_manual_retry_only_before_send(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_public_ai('settings', daily_limit=2, interval_seconds=5)
        self._yushang_news()
        self._yushang_generate()
        self._yushang_generate('midday')
        self.assertFalse(self.yushang_app.state()['items'][0]['call_reserved'])
        self.assertEqual(self.yushang_ai.state()['today_calls'], 1)
        self.yushang_at += timedelta(seconds=7)
        self._yushang_generate('midday')
        self._yushang_generate('postmarket')
        self.assertEqual(self.yushang_ai.state()['today_calls'], 2)
        self.assertEqual(self.yushang_transport.call_count, 2)
        yushang_infos = self.yushang_ai.state()['logs']
        self.assertEqual([(v['task'], v['status'], v['input_tokens'], v['count']) for v in yushang_infos],
                         [('briefing_midday', 'success', 42, 1), ('briefing_premarket', 'success', 42, 1)])
        self.assertEqual({v['type']: v['status'] for v in self.yushang_app.state()['items']},
                         {'premarket': 'success', 'midday': 'success', 'postmarket': 'failed'})
        self.assertFalse(self._yushang_generate()['queued'])

    def test_yushang_pinned_route_does_not_switch_and_inherits_round_robin(self):
        yushang_a = self._yushang_model(yushang_enabled=False)
        yushang_b = self._yushang_model('model-b', yushang_protocol='openai_responses')
        yushang_c = self._yushang_model('model-c', yushang_protocol='vllm_chat')
        self._yushang_bind(yushang_b, yushang_c, yushang_strategy='round_robin')
        self._yushang_save(premarket={'model_id': yushang_a})
        self._yushang_news()
        self._yushang_generate()
        self.assertIn('未改投', self.yushang_app.state()['items'][0]['error'])
        self.yushang_transport.assert_not_called()
        self._yushang_generate('midday')
        self._yushang_generate('postmarket')
        yushang_calls = self.yushang_transport.call_args_list
        self.assertEqual([v.args[0].yushang_id for v in yushang_calls], [yushang_b, yushang_c])
        self.assertFalse(yushang_calls[0].args[1]['store'])
        self.assertEqual(yushang_calls[1].args[1]['chat_template_kwargs'], {'enable_thinking': False})
        for yushang_call in yushang_calls:
            self.assertNotIn('tools', yushang_call.args[1])
            self.assertNotIn('response_format', yushang_call.args[1])
            self.assertNotIn('format', yushang_call.args[1].get('text', {}))
        for yushang_kind in ('midday', 'postmarket'):
            self.assertIn(_YUSHANG_MARKDOWN, self._yushang_get('type=' + yushang_kind)['text'])

    def test_yushang_paid_concurrent_claim_and_interrupted_claim_survives_restart(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_news()
        yushang_entered = threading.Event()
        yushang_results = []

        def yushang_block(yushang_endpoint, yushang_payload):
            yushang_entered.set()
            self.yushang_release.wait(5)
            return self._yushang_reply(yushang_endpoint, yushang_payload)

        self.yushang_transport.side_effect = yushang_block
        # SQLite claims the same period even across service objects; the shared AI lock also blocks another period.
        yushang_thread = threading.Thread(target=lambda: yushang_results.append(self._yushang_generate()), daemon=True)
        yushang_thread.start()
        try:
            self.assertTrue(yushang_entered.wait(3))
            yushang_other = self._yushang_app()
            self.assertFalse(self._yushang_generate(yushang_app=yushang_other)['queued'])
            self._yushang_generate('midday', yushang_app=yushang_other)
            self.assertIn('并发', next(v for v in yushang_other.state()['items'] if v['type'] == 'midday')['error'])
            self.assertEqual(self.yushang_transport.call_count, 1)
        finally:
            self.yushang_release.set()
            yushang_thread.join(5)
        self.assertEqual(len(yushang_results), 1)
        self.assertIsNotNone(self._yushang_get())

        # Simulate power loss after paid reservation persisted and before the response was archived.
        self._yushang_sql("UPDATE yushang_briefings SET status='running',text=NULL,generated_at=NULL WHERE type='premarket'")
        self.yushang_at += timedelta(minutes=11)
        yushang_restarted_ai = yushang_ai_module.YushangAI(self.yushang_db, self.yushang_stop, lambda *_: None)
        yushang_restarted = self._yushang_app(yushang_restarted_ai)
        self.assertEqual(self._yushang_generate(yushang_app=yushang_restarted)['status'], 'interrupted')
        self.assertTrue(next(v for v in yushang_restarted.state()['items'] if v['type'] == 'premarket')['call_reserved'])
        self.assertIsNone(self._yushang_get())
        self.assertEqual(self.yushang_transport.call_count, 1)
        self.assertEqual(yushang_restarted_ai.state()['today_calls'], 1)

    def test_yushang_never_archives_model_credentials_or_raw_network_errors(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_news()
        self.yushang_transport.side_effect = lambda yushang_e, yushang_p: self._yushang_reply(
            yushang_e, yushang_p, '## 本期判断\n\n' + _YUSHANG_KEY)
        self._yushang_generate()
        self.assertEqual(self.yushang_app.state()['items'][0]['error'], '简报响应包含敏感内容，已丢弃。')
        self.yushang_transport.side_effect = ConnectionResetError('provider echoed ' + _YUSHANG_KEY)
        self._yushang_generate('midday')
        self.assertEqual(self._yushang_get(yushang_history=True), {'items': []})
        self.assertNotIn(_YUSHANG_KEY, str(self.yushang_app.state()))
        self.assertNotIn(_YUSHANG_KEY, str(self.yushang_ai.state()['logs']))
        self.assertEqual(self.yushang_transport.call_count, 2)

    def test_yushang_period_headers_and_cutoff_with_and_without_tools(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_news()
        for yushang_deep, yushang_day in ((False, 13), (True, 14)):
            self._yushang_set_time(16, 20, yushang_day)
            if yushang_deep:
                self._yushang_news('next-periods', '2026-12-13T22:00:00Z')
                self._yushang_deep()
            for yushang_kind, yushang_title, yushang_time in (
                    ('premarket', '盘前早报', '07:40:00'), ('midday', '午间复盘', '12:10:00'),
                    ('postmarket', '盘后复盘', '16:10:00')):
                with self.subTest(deep=yushang_deep, kind=yushang_kind):
                    self.assertTrue(self._yushang_generate(yushang_kind)['queued'])
                    yushang_text = self._yushang_get('type=' + yushang_kind)['text']
                    yushang_date = f'2026-12-{yushang_day}'
                    self.assertEqual(yushang_text, f'# {yushang_title} · {yushang_date}\n\n'
                        f'观察截止：{yushang_date} {yushang_time}（北京时间）。\n\n' + _YUSHANG_MARKDOWN)
        self.assertEqual(self.yushang_transport.call_count, 6)

    def test_yushang_legacy_structured_prose_without_required_sections_or_refs(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_news()
        self._yushang_news('uncited', '2026-12-12T21:58:00Z')
        yushang_section_body = '旧分节稿保留 **原来的强调**。'
        yushang_final_body = '旧终稿保留数字 99.9% 与未经材料证实的判断。'
        for yushang_deep, yushang_kind, yushang_data, yushang_body in (
                (False, 'premarket', {'sections': [{'heading': '自定小节', 'entries': [
                    {'text': yushang_section_body, 'refs': ['N99']}, {'text': '未填写引用也保留。'}]}]}, yushang_section_body),
                (True, 'midday', {'final': {'watch': [{'text': yushang_final_body, 'refs': ['M99']}]}}, yushang_final_body)):
            with self.subTest(deep=yushang_deep, kind=yushang_kind):
                if yushang_deep:
                    self._yushang_deep()
                self.yushang_transport.side_effect = lambda e, p: self._yushang_deep_reply(e, p, yushang_data)
                self._yushang_generate(yushang_kind)
                yushang_text = self._yushang_get('type=' + yushang_kind)['text']
                self.assertIn(yushang_body, yushang_text)
                self.assertNotIn('N99', yushang_text)
                self.assertNotIn('M99', yushang_text)
                yushang_item = next(v for v in self.yushang_app.state()['items'] if v['type'] == yushang_kind)
                self.assertEqual({v['id'] for v in yushang_item['evidence']}, {'article-1', 'uncited'})
        self.assertEqual(self.yushang_transport.call_count, 2)

    def _yushang_deep(self):
        yushang_tools = Mock()
        yushang_tools.initial.return_value = []
        yushang_tools.catalog.return_value = [dict(name='evidence_timeline', description='核对候选新闻', args={})]
        yushang_tools.run.return_value = [dict(id='M01', source='公开报道样本', label='事件线索',
            body={'ref': 'N01'}, as_of='2026-12-12T22:00:00Z')]
        yushang_factory = Mock(return_value=yushang_tools)
        self.yushang_app = self._yushang_app(yushang_deep=True, yushang_tool_factory=yushang_factory)
        return yushang_factory, yushang_tools

    def _yushang_deep_reply(self, yushang_ep, yushang_payload, yushang_data=_YUSHANG_MARKDOWN):
        return self._yushang_reply(yushang_ep, yushang_payload,
            yushang_data if isinstance(yushang_data, str) else json.dumps(yushang_data, ensure_ascii=False))

    def test_yushang_deep_auto_pins_one_model_and_logs_all_turns_across_due_minute(self):
        yushang_model = self._yushang_model(yushang_protocol='openai_responses')
        yushang_other = self._yushang_model('model-b', yushang_key='alternate-fixture-key')
        self._yushang_bind(yushang_model, yushang_other, yushang_strategy='round_robin')
        yushang_factory, yushang_tools = self._yushang_deep()
        self._yushang_save(premarket={'enabled': True, 'prompt': '核对事件传导'})
        self._yushang_news(yushang_excerpt='测试 https://intranet.example/notes?private-extra')
        yushang_started = self.yushang_at
        self._yushang_set_time(7, 40)

        def yushang_reply(yushang_ep, yushang_payload):
            yushang_input = json.loads(yushang_payload['input'])
            self.assertEqual(yushang_input['instruction'], '核对事件传导')
            self.assertNotIn('private-extra', str(yushang_input))
            self.assertNotIn('tracking', str(yushang_input))
            if not yushang_input['facts']:
                self.yushang_at += timedelta(seconds=61)
                return self._yushang_deep_reply(yushang_ep, yushang_payload, {'tool': {'name': 'evidence_timeline', 'args': {}}})
            self.assertEqual(yushang_input['facts'][0]['id'], 'M01')
            return self._yushang_deep_reply(yushang_ep, yushang_payload)

        self.yushang_transport.side_effect = yushang_reply
        self.yushang_app._yushang_tick(self.yushang_at, yushang_started)
        self.assertEqual([v.args[0].yushang_id for v in self.yushang_transport.call_args_list], [yushang_model, yushang_model])
        for yushang_call in self.yushang_transport.call_args_list:
            self.assertNotIn('format', yushang_call.args[1].get('text', {}))
            self.assertFalse(yushang_call.args[1]['store'])
        self.assertEqual(self._yushang_sql('SELECT cursor FROM yushang_ai_bindings WHERE task="annotation"'), [(1,)])
        self.assertEqual(self.yushang_ai.state()['today_calls'], 2)
        self.assertEqual([(v['status'], v['input_tokens'], v['output_tokens']) for v in self.yushang_ai.state()['logs']],
                         [('success', 42, 11), ('success', 42, 11)])
        self.assertEqual(self._yushang_sql('SELECT yushang_input_ids FROM yushang_briefing_inputs'), [('[' + json.dumps('article-1') + ']',)])
        self.assertIn(_YUSHANG_MARKDOWN, self._yushang_get()['text'])
        self.assertEqual(yushang_factory.call_count, 1)
        self.assertEqual(yushang_factory.call_args.args[2].minute, 40)
        self.assertEqual({*yushang_factory.call_args.args[3][0]}, {'ref', 'id', 'title', 'excerpt', 'published_at', 'source'})
        yushang_tools.run.assert_called_once_with('evidence_timeline', {})
        self.assertFalse(self._yushang_generate()['queued'])

    def test_yushang_deep_real_tool_catalog_and_cutoff_with_offline_feeds(self):
        import yushang_brief_tools as yushang_provider

        self._yushang_bind(self._yushang_model())
        self._yushang_set_time(16, 10, 15)
        self._yushang_news(yushang_at='2026-12-15T06:00:00Z', yushang_title='半导体公司（688981）披露交付')
        self._yushang_news('late', yushang_at='2026-12-15T08:10:01Z')
        self.yushang_app = self._yushang_app(yushang_deep=True)
        yushang_cut = self.yushang_at.astimezone(timezone.utc)
        yushang_close = dict(trade_date='2026-12-15', basis='post_close', status='partial',
            collected_at='2026-12-15T08:01:00Z', breadth=dict(adv=3, dec=4, flat=1, total=8,
                as_of='2026-12-15T07:00:00Z', source='模拟宽度', scope='沪深样本'))
        yushang_board = {'us.INX': (yushang_cut.replace(hour=5, minute=0) - timedelta(days=1),
            dict(name='标普指数', code='us.INX', market='美股', basis='历史来源快照', price=5500.0, pct=-0.5))}
        yushang_turns = []

        def yushang_reply(yushang_ep, yushang_payload):
            yushang_input = json.loads(yushang_payload['messages'][1]['content'])
            yushang_turns.append(yushang_input)
            self.assertEqual([v['id'] for v in yushang_input['news']], ['N01'])
            if len(yushang_turns) == 1:
                self.assertTrue({'evidence_timeline', 'stock_check', 'market_close'} <= {v['name'] for v in yushang_input['catalog']})
                return self._yushang_deep_reply(yushang_ep, yushang_payload, {'tools': [
                    {'name':'evidence_timeline', 'args': {'refs': ['N01']}}, {'name':'stock_check', 'args': {'code':'688981'}}]})
            yushang_facts = {v['label']: v['id'] for v in yushang_input['facts']}
            yushang_final = json.loads(json.dumps(_YUSHANG_DEEP_FINAL))
            yushang_final['final']['transmission'][0].update(refs=['N01', yushang_facts['N01 报道线索'], yushang_facts['个股时点报价']],
                                                            asset_ref=yushang_facts['个股时点报价'])
            yushang_final['final']['structure'] = [{'text': '仅凭市场宽度不足以区分行业分化和全面走弱。', 'refs': [yushang_facts['市场宽度']]}]
            return self._yushang_deep_reply(yushang_ep, yushang_payload, yushang_final)

        self.yushang_transport.side_effect = yushang_reply
        with ExitStack() as yushang_mocks:
            for yushang_module_, yushang_name, yushang_result in (
                    (yushang_provider, '_yushang_now', yushang_cut), (yushang_provider, '_yushang_close_archive', yushang_close),
                    (yushang_provider, 'yushang_global_board', yushang_board), (yushang_provider, 'yushang_global_macro', {}),
                    (yushang_provider.yushang_mkt, '_yushang_quotes', {'sh688981': dict(name='模拟科技', price=31.5,
                                                                                    prev_close=32, quote_time='2026-12-15T06:45:00Z')})):
                yushang_mocks.enter_context(patch.object(yushang_module_, yushang_name, return_value=yushang_result))
            self._yushang_generate('postmarket')
        yushang_text = self._yushang_get('type=postmarket')['text']
        self.assertNotIn('37.5%', yushang_text)  # the model did not write this number
        self.assertTrue(any(v['label']=='市场宽度' and v['body']['adv']==3 and v['body']['total']==8
                            for v in yushang_turns[-1]['facts']))
        self.assertIn('市场宽度', yushang_text)
        self.assertNotIn('行情证据', yushang_text)
        self.assertNotIn('【M', yushang_text)
        self.assertTrue(any(v['label']=='个股时点报价' and v['body']['code']=='sh688981' for v in yushang_turns[-1]['facts']))
        self.assertTrue(any(v['body'].get('pct')==-0.5 for v in yushang_turns[-1]['facts']))
        self.assertEqual(self.yushang_transport.call_count, 2)

    def test_yushang_deep_balances_sources_and_rejects_late_received_manual_backfill(self):
        self._yushang_bind(self._yushang_model())
        yushang_factory, _ = self._yushang_deep()
        self._yushang_set_time(16, 20, 15)
        for yushang_i in range(32):
            self._yushang_news(f'wire-{yushang_i}', f'2026-12-15T08:0{yushang_i // 10}:{yushang_i % 10:02d}Z',
                yushang_title='云计算科技快讯', yushang_source='CNBC' if yushang_i % 2 else 'C.N.B.C.')
        yushang_story = self._yushang_news('a-share-initial', '2026-12-15T06:00:00Z',
            yushang_title='证监会发布监管政策', yushang_source='国内发布')
        self._yushang_news('a-share-repeat', '2026-12-15T06:01:00Z', yushang_title='证监会发布监管政策',
            yushang_story=yushang_story, yushang_source='国内发布')
        for yushang_i in range(8):
            self._yushang_news(f'domestic-{yushang_i}', f'2026-12-15T05:0{yushang_i}:00Z',
                yushang_title='A股上市公司公告与交付', yushang_source='交易所披露')
            self._yushang_news(f'region-{yushang_i}', f'2026-12-15T05:0{yushang_i}:01Z',
                yushang_title='海外政策消息', yushang_source='国际公共源')
        self._yushang_news('late-received', '2026-12-15T08:09:56Z', yushang_received='2026-12-15T08:10:02Z')
        self._yushang_news('at-cutoff', '2026-12-15T08:09:57Z', yushang_received='2026-12-15T08:10:00Z')
        self.yushang_transport.side_effect = self._yushang_deep_reply
        self._yushang_generate('postmarket')
        yushang_selected = [v['id'] for v in yushang_factory.call_args.args[3]]
        self.assertEqual(len(yushang_selected), 24)
        self.assertIn('at-cutoff', yushang_selected)
        self.assertNotIn('late-received', yushang_selected)
        self.assertIn('a-share-repeat', yushang_selected)
        self.assertNotIn('a-share-initial', yushang_selected)
        self.assertTrue(any(v.startswith('region-') for v in yushang_selected))
        self.assertLess(sum(v.startswith('wire-') for v in yushang_selected), 12)
        self.assertEqual(json.loads(self._yushang_sql('SELECT yushang_input_ids FROM yushang_briefing_inputs')[0][0]), yushang_selected)

    def test_yushang_deep_paid_protocol_failures_are_not_retried_or_published(self):
        self._yushang_bind(self._yushang_model())
        _, yushang_tools = self._yushang_deep()
        self._yushang_news()
        for yushang_kind, yushang_content, yushang_finish, yushang_error in (
                ('premarket', ' \n\t ', 'stop', '模型未返回兼容的生成响应。'),
                ('midday', '## 未完成的机构正文', 'length', '模型未返回兼容的生成响应。'),
                ('postmarket', '{"tool":{"name":"DO_NOT_RELEASE","args":[]}}', 'stop',
                 '简报工具请求无效：名称或参数不符合本期工具目录。')):
            with self.subTest(kind=yushang_kind):
                def yushang_reply(yushang_ep, yushang_payload):
                    yushang_wire = self._yushang_reply(yushang_ep, yushang_payload, yushang_content)
                    yushang_wire['choices'][0]['finish_reason'] = yushang_finish
                    return yushang_wire
                self.yushang_transport.side_effect = yushang_reply
                self._yushang_generate(yushang_kind)
                self.assertNotIn('response_format', self.yushang_transport.call_args.args[1])
                self.assertFalse(self._yushang_generate(yushang_kind)['queued'])
                yushang_item = next(v for v in self.yushang_app.state()['items'] if v['type'] == yushang_kind)
                self.assertTrue(yushang_item['call_reserved'])
                yushang_log = self.yushang_ai.state()['logs'][0]
                self.assertEqual((yushang_log['status'], yushang_log['input_tokens'], yushang_log['output_tokens']),
                                 ('failed', 42, 11))
                self.assertIn(yushang_error, YUSHANG_VALIDATION_ERRORS)
                self.assertEqual(yushang_log['error'], yushang_error)
                self.assertEqual(yushang_item['status'], 'failed')
                self.assertEqual(yushang_item['error'], yushang_error)
                self.assertIsNone(self._yushang_get('type=' + yushang_kind))
                self.assertIsNone(yushang_item['text'])
                self.assertNotRegex(str(yushang_item) + str(yushang_log), 'DO_NOT_RELEASE|未完成的机构正文')
                self.assertEqual(yushang_item['evidence'], [])
        yushang_tools.run.assert_not_called()
        self.assertEqual(self.yushang_transport.call_count, 3)
        self.assertFalse(self._yushang_get(yushang_history=True)['items'])

    def test_yushang_plain_text_is_not_a_failed_json_parse_but_empty_legacy_object_is_not_a_report(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_news()
        self.yushang_transport.side_effect = lambda e, p: self._yushang_reply(e, p, 'invalid JSON')
        self._yushang_generate()
        self.assertTrue(self._yushang_get()['text'].endswith('\n\ninvalid JSON'))
        self.yushang_transport.side_effect = lambda e, p: self._yushang_reply(e, p, '{}')
        self._yushang_generate('midday')
        self.assertIsNone(self._yushang_get('type=midday'))
        yushang_item = next(v for v in self.yushang_app.state()['items'] if v['type'] == 'midday')
        self.assertEqual(yushang_item['status'], 'failed')
        self.assertEqual(yushang_item['error'], '简报未返回可发布的正文。')
        self.assertEqual(self.yushang_transport.call_count, 2)

    def test_yushang_tool_free_mode_does_not_publish_control_objects_as_articles(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_news()
        self.yushang_transport.side_effect = lambda e, p: self._yushang_deep_reply(e, p, {
            'tool': {'name': 'evidence_timeline', 'args': {}}, 'text': '工具请求中的文字不是终稿。'})
        self._yushang_generate()
        self.assertIsNone(self._yushang_get())
        self.assertEqual(self.yushang_app.state()['items'][0]['status'], 'failed')
        self.assertEqual(self.yushang_transport.call_count, 1)

    def test_yushang_repeated_tool_request_delegates_once_then_accepts_final_only_markdown(self):
        self._yushang_bind(self._yushang_model())
        _, yushang_tools = self._yushang_deep()
        self._yushang_news()
        yushang_tool = dict(tool=dict(name='evidence_timeline', args={}))
        yushang_content = iter((yushang_tool, yushang_tool, _YUSHANG_MARKDOWN))
        self.yushang_transport.side_effect = lambda e, p: self._yushang_deep_reply(e, p, next(yushang_content))
        self._yushang_generate()
        self.assertTrue(self._yushang_get()['text'].endswith(_YUSHANG_MARKDOWN))
        self.assertEqual(self.yushang_transport.call_count, 3)
        yushang_tools.run.assert_called_once_with('evidence_timeline', {})
        yushang_payload = self.yushang_transport.call_args.args[1]
        self.assertIn('final-only', yushang_payload['messages'][0]['content'])
        self.assertEqual(json.loads(yushang_payload['messages'][1]['content'])['catalog'], [])
        self.assertNotIn('response_format', yushang_payload)
        self.assertEqual(self.yushang_ai.state()['today_calls'], 3)

    def test_yushang_old_paid_invalid_report_not_requeued_by_upgrade(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_set_time(16, 10, 15)
        self._yushang_news(yushang_at='2026-12-15T07:55:00Z')
        self.yushang_transport.side_effect = lambda e, p: self._yushang_reply(e, p, ' \t\n ')
        self._yushang_generate('postmarket')
        self.assertEqual(self.yushang_app.state()['items'][0]['status'], 'failed')
        yushang_legacy_error = '简报正文或引用不符合证据约束，已丢弃。'
        self._yushang_sql('UPDATE yushang_briefings SET error=?', yushang_legacy_error)
        yushang_factory, _ = self._yushang_deep()
        self.assertEqual(self._yushang_generate('postmarket')['status'], 'failed')
        yushang_item = self.yushang_app.state()['items'][0]
        self.assertEqual(yushang_item['error'], yushang_legacy_error)
        self.assertTrue(yushang_item['call_reserved'])
        self.assertIsNone(self._yushang_get('type=postmarket'))
        self.assertEqual(self.yushang_transport.call_count, 1)
        yushang_factory.assert_not_called()

    def test_yushang_deep_no_local_cap_and_terminal_timeout_not_reopened(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_deep()
        self._yushang_news()
        self._yushang_public_ai('settings', daily_limit=1)
        yushang_tool_json = {'tool': {'name': 'evidence_timeline', 'args': {}}}
        self.yushang_transport.side_effect = lambda e, p: self._yushang_deep_reply(e, p,
            _YUSHANG_DEEP_FINAL if json.loads(p['messages'][1]['content'])['facts'] else yushang_tool_json)
        self._yushang_generate()
        self.assertEqual(self.yushang_transport.call_count, 2)
        self.assertIsNone(self.yushang_app.state()['items'][0]['error'])
        self.assertIn('补库', self._yushang_get()['text'])
        self.assertFalse(self._yushang_generate()['queued'])

        def yushang_reply(yushang_ep, yushang_payload):
            if not json.loads(yushang_payload['messages'][1]['content'])['facts']:
                return self._yushang_deep_reply(yushang_ep, yushang_payload, yushang_tool_json)
            raise ValueError('模型请求超时。')

        self.yushang_transport.side_effect = yushang_reply
        with patch.object(yushang_module, '_YUSHANG_TIMEOUT_DELAYS', (0,) * 5):
            self._yushang_generate('midday')
        yushang_app = self._yushang_app(yushang_deep=True)
        self.assertFalse(self._yushang_generate('midday', yushang_app=yushang_app)['queued'])
        self.assertEqual(self.yushang_transport.call_count, 9)
        self.assertEqual(self.yushang_ai.state()['today_calls'], 9)
        self.assertEqual([(i['status'], i['input_tokens']) for i in self.yushang_ai.state()['logs']],
                         [('failed', None)] * 6 + [('success', 42)] * 3)
        self.assertIsNone(self._yushang_get('type=midday'))

    def test_yushang_deep_waits_global_interval_without_dispatch_and_stops_promptly(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_deep()
        self._yushang_news()
        self._yushang_public_ai('settings', interval_seconds=3)
        yushang_tool_json = {'tool': {'name': 'evidence_timeline', 'args': {}}}
        self.yushang_transport.side_effect = lambda e, p: self._yushang_deep_reply(e, p, yushang_tool_json)
        yushang_wait_times = []

        def yushang_wait(yushang_seconds):
            yushang_wait_times.append(yushang_seconds)
            self.assertEqual(self.yushang_transport.call_count, 1)
            self.assertEqual(self.yushang_ai.state()['scheduler']['active'], 0)
            self.yushang_at += timedelta(seconds=yushang_seconds)
            if len(yushang_wait_times) == 2:
                self.yushang_stop.set()
                return True
            return False

        with patch.object(self.yushang_stop, 'wait', side_effect=yushang_wait):
            self._yushang_generate()
        self.assertEqual(yushang_wait_times, [1.0, 1.0])
        self.assertEqual(self.yushang_ai.state()['today_calls'], 1)
        self.assertEqual(self.yushang_transport.call_count, 1)
        self.assertIn('正在停止', self.yushang_app.state()['items'][0]['error'])
        self.assertIsNone(self._yushang_get())

    def test_yushang_deep_log_update_failure_prevents_continuation(self):
        self._yushang_bind(self._yushang_model())
        _, yushang_tools = self._yushang_deep()
        self._yushang_news()
        yushang_tool_json = {'tool': {'name': 'evidence_timeline', 'args': {}}}
        self.yushang_transport.side_effect = lambda e, p: self._yushang_deep_reply(e, p, yushang_tool_json)
        with patch.object(self.yushang_ai, '_yushang_log_finish', side_effect=sqlite3.OperationalError('storage')), self.assertLogs('yushang_ai', level='WARNING'):
            self._yushang_generate()
        self.assertEqual(self.yushang_ai.state()['today_calls'], 1)
        self.assertEqual(self.yushang_ai.state()['scheduler']['active'], 0)
        self.assertIn('用量日志未能确认', self.yushang_app.state()['items'][0]['error'])
        self.assertFalse(self._yushang_generate()['queued'])
        self.assertEqual(self.yushang_transport.call_count, 1)
        yushang_tools.run.assert_not_called()

    def test_yushang_deep_no_usage_no_second_paid_request(self):
        self._yushang_bind(self._yushang_model())
        _, yushang_tools = self._yushang_deep()
        self._yushang_news()

        def yushang_reply(yushang_ep, yushang_payload):
            yushang_response = self._yushang_deep_reply(yushang_ep, yushang_payload, {'tool': {'name': 'evidence_timeline', 'args': {}}})
            yushang_response.pop('usage')
            return yushang_response

        self.yushang_transport.side_effect = yushang_reply
        self._yushang_generate()
        self.assertIn('模型未返回完整用量', self.yushang_app.state()['items'][0]['error'])
        self.assertIsNone(self._yushang_get())
        yushang_tools.run.assert_not_called()
        self.assertEqual(self.yushang_transport.call_count, 1)
        self.assertFalse(self._yushang_generate()['queued'])

    def test_yushang_start_is_idempotent_and_wakes_on_due(self):
        self._yushang_bind(self._yushang_model())
        self._yushang_news()
        self._yushang_save(premarket={'enabled': True})
        yushang_background = self._yushang_app(yushang_sync=False)
        yushang_background.start()
        yushang_first = yushang_background._yushang_thread
        yushang_background.start()
        self.assertIs(yushang_background._yushang_thread, yushang_first)
        self._yushang_set_time(7, 40)
        yushang_deadline = time.monotonic() + 4
        while self._yushang_get() is None and time.monotonic() < yushang_deadline:
            time.sleep(0.02)
        self.assertIsNotNone(self._yushang_get())
        self.assertEqual(self.yushang_transport.call_count, 1)


if __name__ == '__main__':
    unittest.main()

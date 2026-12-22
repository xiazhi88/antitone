"""Model-pool contract: real HTTP on random loopback ports, temporary SQLite only."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import yushang_ai as ai
from yushang_collector import yushang_init_db


_YUSHANG_RESULT = {'summary': '来自模拟模型', 'importance': 4, 'sentiment': 0.25,
                   'tickers': ['600519'], 'sectors': ['食品饮料']}


class YushangPoolFixture(BaseHTTPRequestHandler):
    def log_message(self, *yushang_ignored):
        pass

    def _yushang_receive(self):
        yushang_size = int(self.headers.get('Content-Length', 0))
        yushang_body = json.loads(self.rfile.read(yushang_size)) if yushang_size else None
        self.server.yushang_records.append((self.command, self.path, self.headers.get('Authorization'), yushang_body))
        if self.command == 'GET':
            yushang_data = {'data': [{'id': 'fixture-a'}, 'fixture-b', 'fixture-a',
                                     {'id': self.headers.get('Authorization')}, None]}
        else:
            yushang_text = (self.server.yushang_override if self.server.yushang_override is not None else
                            'OK' if 'Reply with exactly: OK' in json.dumps(yushang_body) else
                            json.dumps(_YUSHANG_RESULT, ensure_ascii=False))
            if self.path.endswith('/responses'):
                yushang_data = {'status': 'completed', 'output': [{'type': 'reasoning'}, {'type': 'message',
                    'role': 'assistant', 'content': [{'type': 'output_text', 'text': yushang_text}]}],
                    'usage': {'input_tokens': 13, 'output_tokens': 7}}
            else:
                yushang_data = {'choices': [{'message': {'content': yushang_text}}],
                                'usage': {'prompt_tokens': 11, 'completion_tokens': 5}}
        yushang_raw = json.dumps(yushang_data).encode()
        self.send_response(self.server.yushang_status)
        if self.server.yushang_location:
            self.send_header('Location', self.server.yushang_location)
        self.send_header('Content-Length', str(len(yushang_raw)))
        self.end_headers()
        self.wfile.write(yushang_raw)

    do_GET = do_POST = _yushang_receive


class YushangPoolTests(unittest.TestCase):
    def setUp(self):
        yushang_temp = tempfile.TemporaryDirectory()
        self.addCleanup(yushang_temp.cleanup)
        self.yushang_db = Path(yushang_temp.name) / 'collector.sqlite3'
        yushang_init_db(self.yushang_db)
        self.yushang_http_a, self.yushang_address_a = self._yushang_server()
        self.yushang_http_b, self.yushang_address_b = self._yushang_server()
        self.yushang_key_a = 'loopback-only-test-key-A'
        self.yushang_key_b = 'loopback-only-test-key-B'
        self.yushang_now = datetime(2026, 12, 12, 12, tzinfo=timezone.utc)
        yushang_patch = patch.object(ai, '_yushang_now', side_effect=lambda: self.yushang_now)
        yushang_patch.start()
        self.addCleanup(yushang_patch.stop)
        self.yushang_stop = threading.Event()
        self.yushang_finished = []
        self.yushang_app = ai.YushangAI(self.yushang_db, self.yushang_stop,
                                       lambda yushang_id, _: self.yushang_finished.append(yushang_id))
        self.addCleanup(self._yushang_shutdown)
        self._yushang_action('settings', enabled=False, auto_backfill=False, global_limit=1,
                             interval_seconds=15, daily_limit=100, max_tokens=800)

    def _yushang_server(self):
        yushang_server = ThreadingHTTPServer(('127.0.0.1', 0), YushangPoolFixture)
        yushang_server.yushang_records = []
        yushang_server.yushang_override = None
        yushang_server.yushang_location = ''
        yushang_server.yushang_status = 200
        yushang_thread = threading.Thread(target=yushang_server.serve_forever, args=(0.02,), daemon=True)
        yushang_thread.start()
        self.addCleanup(yushang_server.server_close)
        self.addCleanup(yushang_thread.join, 5)
        self.addCleanup(yushang_server.shutdown)
        return yushang_server, f'http://127.0.0.1:{yushang_server.server_port}/fixture/v1'

    def _yushang_shutdown(self):
        self.yushang_stop.set()
        if self.yushang_app._yushang_thread is not None:
            self.yushang_app._yushang_thread.join(5)
            self.assertFalse(self.yushang_app._yushang_thread.is_alive())

    def _yushang_action(self, yushang_action, **yushang_fields):
        return self.yushang_app.action({'action': yushang_action, **yushang_fields})

    def _yushang_save(self, yushang_slot, **yushang_fields):
        yushang_slot_a = yushang_slot == 'a'
        return self._yushang_action('model.save', **{'name': f'网关 {yushang_slot}',
            'base_url': self.yushang_address_a if yushang_slot_a else self.yushang_address_b,
            'api_key': self.yushang_key_a if yushang_slot_a else self.yushang_key_b,
            'model': f'fixture-{yushang_slot}', 'timeout': 5, 'concurrency': 1, **yushang_fields})['id']

    def _yushang_bind(self, yushang_task, *yushang_ids, yushang_strategy='single'):
        return self._yushang_action('binding', task=yushang_task, model_ids=list(yushang_ids), strategy=yushang_strategy)

    def _yushang_tick(self):
        self.yushang_now += timedelta(seconds=5)

    def _yushang_insert(self, yushang_id, yushang_source='隔离源'):
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            yushang_conn.execute('''INSERT INTO yushang_news(yushang_id,yushang_title,yushang_published_at,
                yushang_source_name,yushang_source_url,yushang_summary) VALUES(?,?,?,?,?,?)''',
                (yushang_id, f'标题 {yushang_id}', '2026-12-12T11:00:00Z', yushang_source,
                 f'https://fixture.invalid/{yushang_id}', f'摘要 {yushang_id}'))

    def _yushang_wait(self, yushang_predicate):
        yushang_deadline = time.monotonic() + 5
        while not yushang_predicate() and time.monotonic() < yushang_deadline:
            time.sleep(0.025)
        self.assertTrue(yushang_predicate(), self.yushang_app.state())

    def test_pool_list_connect_and_all_three_protocols(self):
        self._yushang_action('settings', interval_seconds=5)
        yushang_chat = self._yushang_save('a', model='')
        yushang_responses = self._yushang_save('b', protocol='openai_responses',
                                               base_url=self.yushang_address_b + '/responses')
        yushang_vllm = self._yushang_save('b', name='私有协议', model='fixture-vllm', protocol='vllm_chat', enabled=False,
                                          base_url=self.yushang_address_b + '/responses')
        self.assertEqual(self.yushang_http_a.yushang_records, [])
        self.assertEqual(self.yushang_http_b.yushang_records, [])
        self.assertEqual(self._yushang_action('model.list', id=yushang_chat), {'models': ['fixture-a', 'fixture-b']})
        self.assertEqual(self.yushang_http_a.yushang_records[0],
                         ('GET', '/fixture/v1/models', 'Bearer ' + self.yushang_key_a, None))
        with self.assertRaisesRegex(ValueError, '间隔'):
            self._yushang_action('model.test', id=yushang_responses)
        self._yushang_action('model.save', id=yushang_chat, model='fixture-a')
        for yushang_id in (yushang_chat, yushang_responses, yushang_vllm):
            self._yushang_tick()
            self.assertTrue(self._yushang_action('model.test', id=yushang_id, title='不可外发的用户样例')['ok'])
        yushang_chat_body = self.yushang_http_a.yushang_records[-1][3]
        self.assertIn('messages', yushang_chat_body)
        self.assertNotIn('chat_template_kwargs', yushang_chat_body)
        yushang_response_req, yushang_vllm_req = self.yushang_http_b.yushang_records
        self.assertEqual(yushang_response_req[1], '/fixture/v1/responses')
        self.assertEqual(yushang_response_req[3]['input'], 'Reply with exactly: OK')
        self.assertIn('max_output_tokens', yushang_response_req[3])
        self.assertFalse(yushang_response_req[3]['store'])
        self.assertEqual(yushang_vllm_req[1], '/fixture/v1/chat/completions')
        self.assertEqual(yushang_vllm_req[3]['chat_template_kwargs'], {'enable_thinking': False})
        yushang_state = self.yushang_app.state()
        self.assertEqual(yushang_state['today_calls'], 4)
        self.assertEqual([(yushang_log['task'], yushang_log['input_tokens'], yushang_log['output_tokens'])
                          for yushang_log in yushang_state['logs']],
                         [('model.test', 11, 5), ('model.test', 13, 7), ('model.test', 11, 5), ('model.list', None, None)])
        self.assertTrue(all(yushang_log['status'] == 'success' and yushang_log['count'] == 0 for yushang_log in yushang_state['logs']))
        self.assertNotIn('不可外发', json.dumps(self.yushang_http_a.yushang_records + self.yushang_http_b.yushang_records,
                                                ensure_ascii=False))

    def test_yushang_annotation_token_zero_omits_protocol_parameter(self):
        yushang_routes = (
            (self._yushang_save('a'), self.yushang_http_a, '/fixture/v1/chat/completions', 'max_tokens'),
            (self._yushang_save('b', protocol='openai_responses'),
             self.yushang_http_b, '/fixture/v1/responses', 'max_output_tokens'),
            (self._yushang_save('b', name='vLLM', model='fixture-vllm', protocol='vllm_chat'),
             self.yushang_http_b, '/fixture/v1/chat/completions', 'max_tokens'),
        )
        def yushang_assert_payload(yushang_record, yushang_path, yushang_expected):
            yushang_method, yushang_url, _, yushang_body = yushang_record
            self.assertEqual((yushang_method, yushang_url), ('POST', yushang_path))
            self.assertEqual({yushang_key: yushang_body[yushang_key]
                              for yushang_key in ('max_tokens', 'max_output_tokens', 'max_completion_tokens')
                              if yushang_key in yushang_body}, yushang_expected)

        self.yushang_app.start()
        yushang_queued = []
        for yushang_id, yushang_gateway, yushang_path, yushang_parameter in yushang_routes:
            self._yushang_bind('annotation', yushang_id)
            for yushang_tokens in (8192, 0):
                with self.subTest(model=yushang_id, max_tokens=yushang_tokens):
                    self._yushang_action('settings', interval_seconds=5, max_tokens=yushang_tokens)
                    self._yushang_tick()
                    yushang_count = len(yushang_gateway.yushang_records)
                    yushang_result = self._yushang_action('test', title='隔离样例', prompt='摘要')['result']
                    self.assertEqual(yushang_result['summary'], _YUSHANG_RESULT['summary'])
                    self.assertEqual(len(yushang_gateway.yushang_records), yushang_count + 1)
                    yushang_assert_payload(yushang_gateway.yushang_records[-1], yushang_path,
                                           {yushang_parameter: yushang_tokens} if yushang_tokens else {})
            with self.subTest(model=yushang_id, background=True):
                yushang_news_id = f'token-zero-{len(yushang_queued)}'
                self._yushang_insert(yushang_news_id)
                self.assertEqual(self._yushang_action('queue', id=yushang_news_id)['queued'], 1)
                yushang_queued.append(yushang_news_id)
                yushang_count = len(yushang_gateway.yushang_records)
                self._yushang_tick()
                self._yushang_assert_committed(*yushang_queued)
                self.assertEqual(len(yushang_gateway.yushang_records), yushang_count + 1)
                yushang_assert_payload(yushang_gateway.yushang_records[-1], yushang_path, {})
        self.assertEqual(self.yushang_app.state()['today_calls'], 9)

    def test_yushang_model_concurrency_changes_only_on_explicit_settings_opt_in(self):
        yushang_default = self._yushang_action('model.save', name='默认并发', base_url=self.yushang_address_a,
                                               model='fixture-default', api_key=self.yushang_key_a)
        self.assertEqual(yushang_default['model']['concurrency'], 8)
        yushang_a = self._yushang_save('a')
        yushang_b = self._yushang_save('b', concurrency=128)
        self._yushang_insert('queued-without-binding')
        self.assertEqual(self._yushang_action('queue', id='queued-without-binding')['queued'], 1)
        self._yushang_action('model.save', id=yushang_b, name='更新名称')
        for yushang_invalid in (0, 129, True, 1.5, '1'):
            with self.subTest(concurrency=yushang_invalid), self.assertRaises(ValueError):
                self._yushang_action('model.save', id=yushang_b, concurrency=yushang_invalid)
        self.assertIsNone(self.yushang_app._yushang_claim())

        def yushang_concurrency():
            return {yushang_model['id']: yushang_model['concurrency']
                    for yushang_model in self.yushang_app.state()['models']}

        yushang_expected = {yushang_default['id']: 8, yushang_a: 1, yushang_b: 128}
        self.assertEqual(yushang_concurrency(), yushang_expected)
        self._yushang_action('settings', global_limit=16, max_tokens=8192, interval_seconds=0, daily_limit=0)
        self.assertEqual(yushang_concurrency(), yushang_expected)
        self._yushang_action('settings', apply_model_concurrency=False)
        self.assertEqual(yushang_concurrency(), yushang_expected)
        with self.assertRaises(ValueError):
            self._yushang_action('settings', apply_model_concurrency=True, daily_limit=-1)
        self.assertEqual(yushang_concurrency(), yushang_expected)
        self._yushang_action('settings', apply_model_concurrency=True)
        self.assertEqual(yushang_concurrency(), dict.fromkeys(yushang_expected, 8))
        yushang_state = self.yushang_app.state()
        self.assertEqual(yushang_state['bindings'], {
            'annotation': {'model_ids': [], 'strategy': 'single'},
            'backfill': {'model_ids': [], 'strategy': 'single'},
        })
        self.assertEqual((yushang_state['pending'], yushang_state['today_calls']), (1, 0))
        self.assertEqual(self.yushang_http_a.yushang_records + self.yushang_http_b.yushang_records, [])

    def test_real_work_routes_fixed_and_round_robin_without_default(self):
        yushang_a = self._yushang_save('a')
        yushang_b = self._yushang_save('b', protocol='openai_responses')
        self._yushang_insert('history-1')
        self._yushang_insert('history-2')
        self._yushang_action('settings', enabled=True, interval_seconds=5, daily_limit=3)
        self._yushang_insert('automatic')
        self._yushang_bind('annotation', yushang_b, yushang_a)
        self._yushang_bind('backfill', yushang_a, yushang_b, yushang_strategy='round_robin')
        self.yushang_app.start()
        self._yushang_wait(lambda: self.yushang_finished == ['automatic'])
        self.assertEqual(self._yushang_action('backfill', limit=2)['queued'], 2)
        self._yushang_tick()
        self._yushang_wait(lambda: len(self.yushang_finished) == 2)
        self._yushang_tick()
        self._yushang_wait(lambda: len(self.yushang_finished) == 3)
        yushang_state = self.yushang_app.state()
        self.assertFalse(yushang_state['has_key'])
        self.assertEqual([(yushang_log['task'], yushang_log['model'], yushang_log['count']) for yushang_log in yushang_state['logs']],
                         [('backfill', 'fixture-b', 1), ('backfill', 'fixture-a', 1), ('annotation', 'fixture-b', 1)])
        self.assertEqual(self.yushang_http_b.yushang_records[0][1], '/fixture/v1/responses')
        self.assertEqual(json.loads(self.yushang_http_b.yushang_records[0][3]['input'])['news']['title'], '标题 automatic')
        self.assertEqual(json.loads(self.yushang_http_a.yushang_records[0][3]['messages'][1]['content'])['news']['title'],
                         f'标题 {self.yushang_finished[1]}')
        self._yushang_tick()
        with self.assertRaisesRegex(ValueError, '额度'):
            self._yushang_action('model.test', id=yushang_a)
        self.assertEqual(yushang_state['today_calls'], 3)

    def test_missing_or_disabled_binding_never_falls_through(self):
        yushang_incomplete = self._yushang_save('a', api_key='')
        self._yushang_insert('backfill-only', '指定回填源')
        self._yushang_action('settings', base_url=self.yushang_address_b, model='legacy',
                             api_key=self.yushang_key_b, enabled=True, interval_seconds=5)
        self._yushang_bind('annotation', yushang_incomplete)
        self.yushang_app.start()
        self._yushang_insert('pending')
        self._yushang_wait(lambda: self.yushang_app.state()['pending'] == 1)
        self.assertEqual(self.yushang_http_a.yushang_records + self.yushang_http_b.yushang_records, [])
        self.assertEqual(self.yushang_app.state()['today_calls'], 0)
        # A blocked annotation must not starve the independent backfill route.
        self.assertEqual(self._yushang_action('backfill', limit=1, source='指定回填源')['queued'], 1)
        self._yushang_wait(lambda: self.yushang_finished == ['backfill-only'])
        self.assertEqual(self.yushang_http_b.yushang_records[0][3]['model'], 'legacy')
        self._yushang_action('model.save', id=yushang_incomplete, api_key=self.yushang_key_a, enabled=False)
        self._yushang_tick()
        self.assertEqual(self.yushang_app.state()['pending'], 1)
        self.assertEqual(self.yushang_http_a.yushang_records, [])
        self.assertEqual(self._yushang_action('model.remove', id=yushang_incomplete), {'ok': True})
        self.assertEqual(self.yushang_app.state()['bindings']['annotation'], {
            'model_ids': [], 'strategy': 'single', 'needs_confirmation': True})
        self.assertEqual(len(self.yushang_http_b.yushang_records), 1)
        self._yushang_bind('annotation')
        self._yushang_wait(lambda: self.yushang_finished == ['backfill-only', 'pending'])
        self.assertEqual(len(self.yushang_http_b.yushang_records), 2)

    def test_bound_endpoint_change_waits_for_confirmation_and_preview_uses_binding(self):
        self._yushang_action('settings', interval_seconds=5, base_url=self.yushang_address_a,
                             model='legacy', api_key=self.yushang_key_a)
        yushang_id = self._yushang_save('a')
        self._yushang_bind('annotation', yushang_id)
        self._yushang_bind('backfill', yushang_id)
        yushang_result = self._yushang_action('test', title='手填样例', prompt='样例指令')['result']
        self.assertEqual(yushang_result['summary'], _YUSHANG_RESULT['summary'])
        self.assertEqual(self.yushang_app.state()['jobs'], [])
        self.assertEqual(self.yushang_http_a.yushang_records[0][3]['model'], 'fixture-a')
        self._yushang_insert('queued-before-change')
        self._yushang_action('queue', id='queued-before-change')
        self._yushang_tick()
        self._yushang_action('model.save', id=yushang_id, base_url=self.yushang_address_b, api_key=self.yushang_key_b)
        for yushang_task in ('annotation', 'backfill'):
            self.assertEqual(self.yushang_app.state()['bindings'][yushang_task], {
                'model_ids': [yushang_id], 'strategy': 'single', 'needs_confirmation': True,
            })
        self.assertIsNone(self.yushang_app._yushang_claim())
        with self.assertRaisesRegex(ValueError, '模型'):
            self._yushang_action('test', title='不发送', prompt='样例指令')
        self.assertEqual(len(self.yushang_http_a.yushang_records), 1)
        self.assertEqual(self.yushang_http_b.yushang_records, [])
        self.assertEqual(self.yushang_app.state()['today_calls'], 1)
        self._yushang_bind('annotation', yushang_id)
        self.assertTrue(self.yushang_app.state()['bindings']['backfill']['needs_confirmation'])
        self.yushang_app.start()
        self._yushang_wait(lambda: self.yushang_finished == ['queued-before-change'])
        self.assertEqual(len(self.yushang_http_a.yushang_records), 1)
        self.assertEqual(len(self.yushang_http_b.yushang_records), 1)
        self.assertEqual(self.yushang_http_b.yushang_records[0][2], 'Bearer ' + self.yushang_key_b)

    def test_no_config_address_isolation_redirect_restart_and_sanitized_failure(self):
        self._yushang_action('settings', interval_seconds=5)
        yushang_id = self._yushang_save('a', api_key='')
        with self.assertRaisesRegex(ValueError, '密钥'):
            self._yushang_action('model.list', id=yushang_id)
        with self.assertRaisesRegex(ValueError, '模型'):
            self._yushang_bind('annotation', 'missing-id')
        self._yushang_action('model.save', id=yushang_id, api_key=self.yushang_key_a)
        self.yushang_http_a.yushang_location = self.yushang_address_b
        self.yushang_http_a.yushang_status = 307
        with self.assertRaisesRegex(ValueError, '重定向'):
            self._yushang_action('model.test', id=yushang_id)
        self.assertEqual(self.yushang_http_b.yushang_records, [])
        for yushang_key in ('', self.yushang_key_a):
            with self.assertRaisesRegex(ValueError, '密钥'):
                self._yushang_action('model.save', id=yushang_id, base_url=self.yushang_address_b, api_key=yushang_key)
        self.assertEqual(self.yushang_app.state()['models'][0]['base_url'], self.yushang_address_a)
        self.assertTrue(self._yushang_action('model.save', id=yushang_id, base_url=self.yushang_address_b,
                                             api_key=self.yushang_key_b)['ok'])
        self._yushang_tick()
        self._yushang_action('model.list', id=yushang_id)
        self.assertEqual(self.yushang_http_b.yushang_records[0][2], 'Bearer ' + self.yushang_key_b)
        self.assertEqual(self._yushang_bind('annotation', yushang_id), {'ok': True})
        self._yushang_insert('secret-echo')
        self._yushang_action('queue', id='secret-echo')
        self.yushang_http_b.yushang_override = json.dumps({**_YUSHANG_RESULT, 'summary': self.yushang_key_b})
        self._yushang_tick()
        self.yushang_app.start()
        self._yushang_wait(lambda: self.yushang_app.state()['failed'] == 1)
        yushang_state = self.yushang_app.state()
        self.assertEqual(yushang_state['logs'][0]['status'], 'failed')
        self.assertEqual(yushang_state['logs'][0]['output_tokens'], 5)
        self.assertIn('敏感内容', yushang_state['logs'][0]['error'])
        self._yushang_shutdown()
        yushang_restarted = ai.YushangAI(self.yushang_db, threading.Event(), lambda *_: None)
        yushang_restart_state = yushang_restarted.state()
        self.assertEqual(yushang_restart_state['today_calls'], 3)
        self.assertEqual(yushang_restart_state['logs'], yushang_state['logs'])
        self.assertEqual(yushang_restart_state['bindings'], yushang_state['bindings'])
        self.assertFalse(yushang_restart_state['models'][0]['has_key'])
        for yushang_secret in (self.yushang_key_a, self.yushang_key_b):
            self.assertNotIn(yushang_secret.encode(), self.yushang_db.read_bytes())
            self.assertNotIn(yushang_secret, json.dumps(yushang_state))

    def _yushang_gates(self):
        yushang_a, yushang_b = _YushangRequestGate(), _YushangRequestGate()
        self.yushang_http_a.yushang_records = yushang_a
        self.yushang_http_b.yushang_records = yushang_b
        self.yushang_action_threads = []

        def yushang_cleanup():
            self.yushang_stop.set()
            yushang_a.open()
            yushang_b.open()
            for yushang_thread in self.yushang_action_threads:
                yushang_thread.join(5)
                self.assertFalse(yushang_thread.is_alive())

        self.addCleanup(yushang_cleanup)
        return yushang_a, yushang_b

    def _yushang_in_thread(self, yushang_action, **yushang_fields):
        from concurrent.futures import Future

        yushang_future = Future()

        def yushang_run():
            try:
                yushang_future.set_result(self._yushang_action(yushang_action, **yushang_fields))
            except Exception as yushang_error:
                yushang_future.set_exception(yushang_error)

        yushang_thread = threading.Thread(target=yushang_run, daemon=True)
        self.yushang_action_threads.append(yushang_thread)
        yushang_thread.start()
        return yushang_future

    def _yushang_expect_request(self, yushang_gate, yushang_index, yushang_slot, *yushang_ids):
        yushang_request = yushang_gate.wait_for_call(yushang_index)
        if yushang_request is None:
            self.fail(f'未收到模型 {yushang_slot} 的第 {yushang_index + 1} 个请求：{self.yushang_app.state()}')
        yushang_method, yushang_path, yushang_auth, yushang_body = yushang_request
        self.assertEqual((yushang_method, yushang_path, yushang_auth, yushang_body['model']), (
            'POST', '/fixture/v1/chat/completions',
            'Bearer ' + (self.yushang_key_a if yushang_slot == 'a' else self.yushang_key_b),
            f'fixture-{yushang_slot}'))
        yushang_content = yushang_body['messages'][1]['content']
        if not yushang_ids:
            self.assertEqual(yushang_content, 'Reply with exactly: OK')
            return None
        yushang_title = json.loads(yushang_content)['news']['title']
        self.assertIn(yushang_title, [f'标题 {yushang_id}' for yushang_id in yushang_ids])
        return yushang_title.removeprefix('标题 ')

    def _yushang_assert_active(self, yushang_total, yushang_models):
        yushang_state = self.yushang_app.state()
        self.assertEqual(yushang_state['scheduler']['active'], yushang_total)
        self.assertEqual({yushang_row['id']: yushang_row['active'] for yushang_row in yushang_state['models']},
                         yushang_models)
        return yushang_state

    def _yushang_assert_committed(self, *yushang_ids):
        self._yushang_wait(lambda: len(self.yushang_finished) == len(yushang_ids)
                           and self.yushang_app.state()['scheduler']['active'] == 0)
        self.assertCountEqual(self.yushang_finished, yushang_ids)
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn:
            yushang_rows = yushang_conn.execute('SELECT news_id, result FROM yushang_ai_results').fetchall()
        self.assertCountEqual([yushang_id for yushang_id, _ in yushang_rows], yushang_ids)
        for _, yushang_value in yushang_rows:
            self.assertEqual(json.loads(yushang_value)['summary'], _YUSHANG_RESULT['summary'])
        self.assertEqual(self.yushang_app.state()['done'], len(yushang_ids))

    def test_priority_capacity_is_shared_with_backfill_and_reuses_first_slot(self):
        yushang_gate_a, yushang_gate_b = self._yushang_gates()
        yushang_a = self._yushang_save('a', timeout=15)
        yushang_b = self._yushang_save('b', concurrency=2, timeout=15)
        for yushang_id in ('first', 'history', 'overflow', 'waiting'):
            self._yushang_insert(yushang_id, yushang_id)
        # The result table has a primary key: count writes too, so an extra upsert is visible.
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            yushang_conn.execute('CREATE TABLE yushang_result_writes(news_id TEXT)')
            for yushang_verb in ('INSERT', 'UPDATE'):
                yushang_conn.execute(f'''CREATE TRIGGER yushang_audit_{yushang_verb}
                    AFTER {yushang_verb} ON yushang_ai_results BEGIN
                    INSERT INTO yushang_result_writes VALUES(NEW.news_id); END''')
        self._yushang_action('settings', enabled=True, interval_seconds=0, global_limit=4,
                             base_url=self.yushang_address_a, model='legacy', api_key=self.yushang_key_a)
        self._yushang_bind('annotation', yushang_b, yushang_a, yushang_strategy='priority')
        self._yushang_bind('backfill', yushang_b, yushang_a, yushang_strategy='priority')
        self.assertEqual(self.yushang_app.state()['bindings']['annotation']['model_ids'], [yushang_b, yushang_a])
        self._yushang_action('queue', id='first')
        self.yushang_app.start()
        self._yushang_expect_request(yushang_gate_b, 0, 'b', 'first')
        self._yushang_assert_active(1, {yushang_a: 0, yushang_b: 1})
        self.assertEqual(self._yushang_action('backfill', limit=1, source='history')['queued'], 1)
        self._yushang_expect_request(yushang_gate_b, 1, 'b', 'history')
        yushang_state = self._yushang_assert_active(2, {yushang_a: 0, yushang_b: 2})
        self.assertEqual(yushang_state['coverage'],
                         dict(total=4, annotated=0, missing=4, backfill_pending=1, retrying=0))
        self._yushang_action('queue', id='overflow')
        self._yushang_expect_request(yushang_gate_a, 0, 'a', 'overflow')
        self.assertEqual(self._yushang_action('queue', id='waiting')['queued'], 1)
        self.assertEqual(self._yushang_action('queue', id='first')['queued'], 0)
        with self.assertRaises(ValueError):
            self._yushang_in_thread('test', title='不应外发到旧默认连接', prompt='样例').result(timeout=5)
        yushang_full = self._yushang_assert_active(3, {yushang_a: 1, yushang_b: 2})
        self.assertEqual(yushang_full['today_calls'], 3)
        self.assertEqual({yushang_job['id']: yushang_job['status'] for yushang_job in yushang_full['jobs']},
                         {'first': 'running', 'history': 'running', 'overflow': 'running', 'waiting': 'pending'})

        yushang_gate_b.release(0)
        self._yushang_expect_request(yushang_gate_b, 2, 'b', 'waiting')
        self._yushang_assert_active(3, {yushang_a: 1, yushang_b: 2})
        yushang_gate_a.open()
        yushang_gate_b.open()
        self._yushang_assert_committed('first', 'history', 'overflow', 'waiting')
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn:
            self.assertCountEqual(yushang_conn.execute('SELECT news_id FROM yushang_result_writes').fetchall(),
                                  [('first',), ('history',), ('overflow',), ('waiting',)])
        yushang_state = self.yushang_app.state()
        self.assertEqual(yushang_state['today_calls'], 4)
        self.assertCountEqual([(yushang_log['task'], yushang_log['model'], yushang_log['status'])
                               for yushang_log in yushang_state['logs']],
                              [('annotation', 'fixture-b', 'success')] * 2
                              + [('annotation', 'fixture-a', 'success'), ('backfill', 'fixture-b', 'success')])
        self.assertEqual((len(yushang_gate_a), len(yushang_gate_b)), (1, 3))

    def test_manual_test_holds_global_slot_and_consumes_daily_budget_with_jobs(self):
        yushang_gate_a, yushang_gate_b = self._yushang_gates()
        yushang_a = self._yushang_save('a', timeout=15)
        yushang_b = self._yushang_save('b', concurrency=2, timeout=15)
        self._yushang_action('settings', interval_seconds=0, global_limit=1, daily_limit=2)
        self._yushang_bind('annotation', yushang_b)
        yushang_manual = self._yushang_in_thread('model.test', id=yushang_a)
        self._yushang_expect_request(yushang_gate_a, 0, 'a')
        for yushang_id in ('queued-1', 'queued-2'):
            self._yushang_insert(yushang_id)
            self._yushang_action('queue', id=yushang_id)
        self.yushang_app.start()
        with self.assertRaisesRegex(ValueError, '并发'):
            self._yushang_in_thread('model.test', id=yushang_b).result(timeout=5)
        self.assertEqual(self._yushang_assert_active(1, {yushang_a: 1, yushang_b: 0})['today_calls'], 1)
        self.assertEqual(len(yushang_gate_b), 0)

        self._yushang_action('settings', global_limit=3)
        # Job ordering is immaterial here. Both limits still have headroom, but the reserved budget is full.
        yushang_first_id = self._yushang_expect_request(yushang_gate_b, 0, 'b', 'queued-1', 'queued-2')
        yushang_second_id = 'queued-2' if yushang_first_id == 'queued-1' else 'queued-1'
        with self.assertRaisesRegex(ValueError, '额度'):
            self._yushang_in_thread('model.test', id=yushang_b).result(timeout=5)
        self.assertEqual(self._yushang_assert_active(2, {yushang_a: 1, yushang_b: 1})['today_calls'], 2)
        yushang_gate_a.release(0)
        self.assertTrue(yushang_manual.result(timeout=5)['ok'])
        yushang_gate_b.release(0)
        self._yushang_assert_committed(yushang_first_id)
        with self.assertRaisesRegex(ValueError, '额度'):
            self._yushang_in_thread('model.test', id=yushang_a).result(timeout=5)
        yushang_state = self.yushang_app.state()
        self.assertEqual((yushang_state['pending'], yushang_state['today_calls']), (1, 2))
        self.assertEqual(len(yushang_gate_b), 1)
        self.yushang_now += timedelta(days=1)
        self._yushang_expect_request(yushang_gate_b, 1, 'b', yushang_second_id)
        yushang_gate_b.release(1)
        self._yushang_assert_committed('queued-1', 'queued-2')
        self.assertEqual(self.yushang_app.state()['today_calls'], 1)
        self.assertEqual((len(yushang_gate_a), len(yushang_gate_b)), (1, 2))

    def test_global_start_interval_is_shared_while_first_request_is_still_held(self):
        yushang_gate_a, yushang_gate_b = self._yushang_gates()
        yushang_a = self._yushang_save('a', timeout=15)
        yushang_b = self._yushang_save('b', timeout=15)
        self._yushang_action('settings', interval_seconds=5, global_limit=2)
        self._yushang_bind('annotation', yushang_b)
        yushang_manual = self._yushang_in_thread('model.test', id=yushang_a)
        self._yushang_expect_request(yushang_gate_a, 0, 'a')
        self._yushang_insert('interval')
        self._yushang_action('queue', id='interval')
        self.yushang_app.start()
        self.yushang_now += timedelta(seconds=4)
        with self.assertRaisesRegex(ValueError, '间隔'):
            self._yushang_in_thread('model.test', id=yushang_b).result(timeout=5)
        self.assertEqual(self._yushang_assert_active(1, {yushang_a: 1, yushang_b: 0})['today_calls'], 1)
        self.assertEqual(len(yushang_gate_b), 0)

        self.yushang_now += timedelta(seconds=1)
        self._yushang_expect_request(yushang_gate_b, 0, 'b', 'interval')
        self._yushang_assert_active(2, {yushang_a: 1, yushang_b: 1})
        self.assertFalse(yushang_manual.done())
        yushang_gate_a.release(0)
        yushang_gate_b.release(0)
        self.assertTrue(yushang_manual.result(timeout=5)['ok'])
        self._yushang_assert_committed('interval')
        self.assertEqual(self.yushang_app.state()['today_calls'], 2)
        self.assertEqual((len(yushang_gate_a), len(yushang_gate_b)), (1, 1))

    def test_lower_concurrency_does_not_revoke_inflight_requests(self):
        yushang_gate_a, yushang_gate_b = self._yushang_gates()
        yushang_a = self._yushang_save('a', concurrency=2, timeout=15)
        yushang_b = self._yushang_save('b', timeout=15)
        self._yushang_action('settings', interval_seconds=0, global_limit=2)
        self._yushang_bind('annotation', yushang_a)
        for yushang_id in ('first', 'second', 'waiting'):
            self._yushang_insert(yushang_id)
        self.yushang_app.start()
        for yushang_index, yushang_id in enumerate(('first', 'second')):
            self._yushang_action('queue', id=yushang_id)
            self._yushang_expect_request(yushang_gate_a, yushang_index, 'a', yushang_id)
        self._yushang_action('settings', global_limit=1)
        self._yushang_action('model.save', id=yushang_a, concurrency=1)
        self._yushang_action('queue', id='waiting')
        yushang_state = self._yushang_assert_active(2, {yushang_a: 2, yushang_b: 0})
        self.assertEqual(yushang_state['scheduler']['global_limit'], 1)
        self.assertEqual(next(yushang_row['concurrency'] for yushang_row in yushang_state['models']
                              if yushang_row['id'] == yushang_a), 1)
        with self.assertRaisesRegex(ValueError, '并发'):
            self._yushang_in_thread('model.test', id=yushang_b).result(timeout=5)

        yushang_gate_a.release(0)
        self._yushang_wait(lambda: self.yushang_app.state()['scheduler']['active'] == 1)
        # Free global headroom, leaving the reduced model's single slot occupied.
        self._yushang_action('settings', global_limit=2)
        with self.assertRaisesRegex(ValueError, '并发'):
            self._yushang_in_thread('model.test', id=yushang_a).result(timeout=5)
        self._yushang_assert_active(1, {yushang_a: 1, yushang_b: 0})
        yushang_gate_a.release(1)
        self._yushang_expect_request(yushang_gate_a, 2, 'a', 'waiting')
        yushang_gate_a.release(2)
        self._yushang_assert_committed('first', 'second', 'waiting')
        self.assertEqual((len(yushang_gate_a), len(yushang_gate_b)), (3, 0))

    def test_priority_skips_unavailable_models_without_retrying_a_failed_call(self):
        yushang_gate_a, yushang_gate_b = self._yushang_gates()
        yushang_disabled = self._yushang_save('a', enabled=False)
        yushang_no_key = self._yushang_save('a', name='缺密钥', model='no-key', api_key='')
        yushang_b = self._yushang_save('b', timeout=15)
        yushang_tail = self._yushang_save('a', name='末选', model='tail')
        self._yushang_action('settings', interval_seconds=0, global_limit=3,
                             base_url=self.yushang_address_a, model='legacy', api_key=self.yushang_key_a)
        self._yushang_bind('annotation', yushang_disabled, yushang_no_key, yushang_b, yushang_tail,
                           yushang_strategy='priority')
        self.yushang_http_b.yushang_status = 502
        self._yushang_insert('failure')
        self._yushang_action('queue', id='failure')
        self.yushang_app.start()
        self._yushang_expect_request(yushang_gate_b, 0, 'b', 'failure')
        yushang_gate_b.release(0)
        self._yushang_wait(lambda: self.yushang_app.state()['failed'] == 1
                           and self.yushang_app.state()['scheduler']['active'] == 0)
        yushang_state = self.yushang_app.state()
        self.assertEqual((yushang_state['today_calls'], yushang_state['pending'], yushang_state['done']), (1, 0, 0))
        self.assertNotIn('result', yushang_state['jobs'][0])
        self.assertEqual(self.yushang_finished, [])
        self.assertEqual((len(yushang_gate_a), len(yushang_gate_b)), (0, 1))

    def _yushang_before_scheduler_db(self, yushang_file):
        # Reuse the standard collector header and base news table; build the AI tables as they were.
        yushang_old_db = self.yushang_db.with_name(yushang_file)
        with closing(sqlite3.connect(self.yushang_db)) as yushang_current:
            yushang_app_id = yushang_current.execute('PRAGMA application_id').fetchone()[0]
            yushang_news_schema = yushang_current.execute('''SELECT sql FROM sqlite_master
                WHERE type='table' AND name='yushang_news' ''').fetchone()[0]
        with closing(sqlite3.connect(yushang_old_db)) as yushang_conn, yushang_conn:
            yushang_conn.execute(f'PRAGMA application_id = {yushang_app_id}')
            yushang_conn.execute(yushang_news_schema)
            yushang_conn.executescript('''
                CREATE TABLE yushang_ai_settings (
                    yushang_singleton INTEGER PRIMARY KEY CHECK (yushang_singleton=1),
                    yushang_enabled INTEGER NOT NULL DEFAULT 0,
                    yushang_base_url TEXT NOT NULL DEFAULT '', yushang_model TEXT NOT NULL DEFAULT '',
                    yushang_temperature REAL NOT NULL DEFAULT 0.2, yushang_max_tokens INTEGER NOT NULL DEFAULT 800,
                    yushang_interval_seconds INTEGER NOT NULL DEFAULT 15, yushang_daily_limit INTEGER NOT NULL DEFAULT 100,
                    yushang_version INTEGER NOT NULL DEFAULT 1, yushang_scan_seq INTEGER NOT NULL DEFAULT 0,
                    yushang_last_call REAL NOT NULL DEFAULT 0);
                INSERT INTO yushang_ai_settings(yushang_singleton,yushang_interval_seconds,yushang_daily_limit)
                    VALUES(1,25,7);
                CREATE TABLE yushang_ai_models (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL, model TEXT NOT NULL,
                    protocol TEXT NOT NULL, timeout INTEGER NOT NULL, enabled INTEGER NOT NULL);
                CREATE TABLE yushang_ai_bindings (
                    task TEXT PRIMARY KEY, model_ids TEXT NOT NULL, strategy TEXT NOT NULL,
                    cursor INTEGER NOT NULL DEFAULT 0, needs_confirmation INTEGER NOT NULL DEFAULT 0);
                INSERT INTO yushang_ai_bindings(task,model_ids,strategy)
                    VALUES('backfill','["old-model"]','single');
            ''')
            yushang_conn.execute('INSERT INTO yushang_ai_models VALUES(?,?,?,?,?,?,?)',
                                 ('old-model', '旧模型', self.yushang_address_a, 'fixture-a', 'openai_chat', 5, 1))
        return yushang_old_db

    def test_scheduler_migrates_legacy_rows_and_keeps_limits_after_restart(self):
        yushang_old_db = self._yushang_before_scheduler_db('before-scheduler.sqlite3')
        yushang_init_db(yushang_old_db)
        self.yushang_app = ai.YushangAI(yushang_old_db, self.yushang_stop, lambda *_: None)
        yushang_state = self._yushang_assert_active(0, {'old-model': 0})
        yushang_scheduler = yushang_state['scheduler']
        self.assertEqual((yushang_scheduler['global_limit'], yushang_scheduler['interval_min'],
                          yushang_scheduler['concurrency_max']), (1, 0, 128))
        self.assertCountEqual(yushang_scheduler['strategies'], ['single', 'round_robin', 'priority'])
        self.assertIs(yushang_state['enabled'], False)
        self.assertIs(yushang_state['auto_backfill'], False)
        self.assertEqual((yushang_state['interval_seconds'], yushang_state['daily_limit'], yushang_state['max_tokens']),
                         (25, 7, 800))
        self.assertEqual(yushang_state['models'][0]['concurrency'], 1)
        self.assertEqual(yushang_state['models'][0]['name'], '旧模型')
        for yushang_action, yushang_fields in (
            ('settings', {'global_limit': 0}), ('settings', {'global_limit': yushang_scheduler['concurrency_max'] + 1}),
            ('settings', {'interval_seconds': 3601}), ('model.save', {'id': 'old-model', 'concurrency': 0}),
        ):
            with self.subTest(yushang_fields=yushang_fields), self.assertRaises(ValueError):
                self._yushang_action(yushang_action, **yushang_fields)
        self._yushang_action('settings', interval_seconds=0, global_limit=3)
        self._yushang_action('settings', daily_limit=8)
        self._yushang_action('model.save', id='old-model', concurrency=2, api_key=self.yushang_key_a)
        self._yushang_action('model.save', id='old-model', name='改名保留并发')
        self._yushang_bind('annotation', 'old-model', yushang_strategy='priority')
        self.assertTrue(self._yushang_action('model.test', id='old-model')['ok'])

        self.yushang_app = ai.YushangAI(yushang_old_db, self.yushang_stop, lambda *_: None)
        yushang_state = self._yushang_assert_active(0, {'old-model': 0})
        self.assertEqual((yushang_state['scheduler']['global_limit'], yushang_state['interval_seconds'],
                          yushang_state['daily_limit'], yushang_state['today_calls']), (3, 0, 8, 1))
        yushang_model = yushang_state['models'][0]
        self.assertEqual((yushang_model['id'], yushang_model['concurrency'], yushang_model['has_key']),
                         ('old-model', 2, False))
        self.assertEqual(yushang_state['bindings'], {
            'annotation': {'model_ids': ['old-model'], 'strategy': 'priority'},
            'backfill': {'model_ids': ['old-model'], 'strategy': 'single'},
        })
        with self.assertRaises(ValueError):
            self._yushang_action('model.test', id='old-model')
        self.assertEqual(len(self.yushang_http_a.yushang_records), 1)
        self.assertEqual(self.yushang_http_b.yushang_records, [])

    def test_yushang_migration_preserves_existing_scheduler_choices(self):
        yushang_old_db = self._yushang_before_scheduler_db('before-auto-backfill.sqlite3')
        with closing(sqlite3.connect(yushang_old_db)) as yushang_conn, yushang_conn:
            yushang_conn.execute('ALTER TABLE yushang_ai_settings ADD COLUMN yushang_global_limit INTEGER NOT NULL DEFAULT 1')
            yushang_conn.execute('ALTER TABLE yushang_ai_models ADD COLUMN concurrency INTEGER NOT NULL DEFAULT 1')
            yushang_conn.execute('''UPDATE yushang_ai_settings SET yushang_enabled=1, yushang_global_limit=6,
                                 yushang_max_tokens=1536, yushang_interval_seconds=27, yushang_daily_limit=13''')
            yushang_conn.execute('UPDATE yushang_ai_models SET concurrency=3 WHERE id=?', ('old-model',))
            yushang_conn.execute('INSERT INTO yushang_ai_models VALUES(?,?,?,?,?,?,?,?)',
                                 ('second-old-model', '另一旧模型', self.yushang_address_b,
                                  'fixture-b', 'openai_responses', 5, 0, 5))
        for _ in range(2):
            yushang_init_db(yushang_old_db)
            yushang_state = ai.YushangAI(yushang_old_db, threading.Event(), lambda *_: None).state()
            self.assertIs(yushang_state['enabled'], True)
            self.assertIs(yushang_state['auto_backfill'], False)
            self.assertEqual((yushang_state['scheduler']['global_limit'], yushang_state['max_tokens'],
                              yushang_state['interval_seconds'], yushang_state['daily_limit']), (6, 1536, 27, 13))
            self.assertEqual({yushang_model['id']: (yushang_model['concurrency'], yushang_model['enabled'],
                                                   yushang_model['has_key'])
                              for yushang_model in yushang_state['models']},
                             {'old-model': (3, True, False), 'second-old-model': (5, False, False)})
            self.assertEqual(yushang_state['bindings']['backfill'], {'model_ids': ['old-model'], 'strategy': 'single'})
        self.assertEqual(self.yushang_http_a.yushang_records + self.yushang_http_b.yushang_records, [])


class _YushangRequestGate:
    """Record a real loopback request before holding its response independently."""

    def __init__(self):
        self.yushang_condition = threading.Condition()
        self.yushang_requests = []
        self.yushang_released = set()
        self.yushang_open = False

    def append(self, yushang_request):
        # The existing HTTP fixture calls append after reading the complete request.
        with self.yushang_condition:
            yushang_index = len(self.yushang_requests)
            self.yushang_requests.append(yushang_request)
            self.yushang_condition.notify_all()
            if not self.yushang_condition.wait_for(
                    lambda: self.yushang_open or yushang_index in self.yushang_released, timeout=10):
                raise TimeoutError('Fake gateway response was not released')

    def __len__(self):
        with self.yushang_condition:
            return len(self.yushang_requests)

    def wait_for_call(self, yushang_index):
        with self.yushang_condition:
            if self.yushang_condition.wait_for(lambda: len(self.yushang_requests) > yushang_index, timeout=5):
                return self.yushang_requests[yushang_index]
            return None

    def release(self, yushang_index):
        with self.yushang_condition:
            self.yushang_released.add(yushang_index)
            self.yushang_condition.notify_all()

    def open(self):
        with self.yushang_condition:
            self.yushang_open = True
            self.yushang_condition.notify_all()

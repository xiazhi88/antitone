"""Briefing transport contracts: isolated SQLite, synthetic credentials, no sockets."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
import unittest
from unittest.mock import MagicMock, Mock, patch
from urllib.error import HTTPError

import yushang_ai as yushang_ai
from yushang_brief_agent import YUSHANG_VALIDATION_ERRORS


_YUSHANG_KEY = 'fixture-only-briefing-key'
_YUSHANG_PRIVATE = 'fixture-private-upstream-error'
_YUSHANG_QUOTA = 'API 余额或可用额度不足。'
_YUSHANG_TIMEOUT = '模型请求超时。'
_YUSHANG_LOG_FAILURE = '简报用量日志未能确认，本期未续发。'
_YUSHANG_RESERVE_FAILURE = '暂时无法预留 AI 调用。'
_YUSHANG_BRIEF = '## 虚构简报\n\n**本期观察**无需 JSON。'
_YUSHANG_RESPONSE_ERROR = '模型未返回兼容的生成响应。'
_YUSHANG_TOOL_ERROR = '简报工具请求无效：名称或参数不符合本期工具目录。'
_YUSHANG_EMPTY_BODY = '简报未返回可发布的正文。'
_YUSHANG_ANNOTATION = {'importance': 3, 'sentiment': 0.1, 'summary': '虚构标注', 'tickers': [], 'sectors': []}


class YushangBriefTransportTests(unittest.TestCase):
    def setUp(self):
        yushang_dir = tempfile.TemporaryDirectory()
        self.addCleanup(yushang_dir.cleanup)
        self.yushang_db = Path(yushang_dir.name) / 'brief-transport.sqlite3'
        self._yushang_sql('CREATE TABLE yushang_news(yushang_seq INTEGER PRIMARY KEY, yushang_id TEXT UNIQUE, yushang_title TEXT)')
        self._yushang_sql('CREATE TABLE yushang_fixture_reservations(model TEXT NOT NULL)')
        self.yushang_clock = datetime(2026, 12, 17, 4, tzinfo=timezone.utc)
        self._yushang_patch(yushang_ai, '_yushang_now', side_effect=lambda: self.yushang_clock)
        self._yushang_patch(yushang_ai.yushang_vault, 'yushang_backend', return_value='memory')
        for yushang_method in ('yushang_load', 'yushang_store', 'yushang_forget'):
            self._yushang_patch(yushang_ai.yushang_vault, yushang_method, side_effect=AssertionError('credential I/O'))
        self._yushang_patch(yushang_ai.socket, 'create_connection', side_effect=AssertionError('network I/O'))
        self._yushang_patch(yushang_ai.http.client, 'HTTPConnection', side_effect=AssertionError('plaintext HTTP'))
        self.yushang_wire = self._yushang_patch(yushang_ai.http.client, 'HTTPSConnection')
        self.yushang_conn = self.yushang_wire.return_value
        self.yushang_stop = threading.Event()
        self.yushang_app = yushang_ai.YushangAI(self.yushang_db, self.yushang_stop, lambda *_: None, restore_keys=False)
        self._yushang_action('settings', enabled=False, auto_backfill=False, global_limit=3)
        self.yushang_a = self._yushang_model('fixture-a')
        self.yushang_b = self._yushang_model('fixture-b')
        self._yushang_action('binding', task='annotation', model_ids=[self.yushang_a, self.yushang_b], strategy='round_robin')
        self._yushang_reply(200, self._yushang_chat())

    def _yushang_patch(self, yushang_object, yushang_method, **yushang_kwargs):
        yushang_patch = patch.object(yushang_object, yushang_method, **yushang_kwargs)
        self.addCleanup(yushang_patch.stop)
        return yushang_patch.start()

    def _yushang_sql(self, yushang_command, *yushang_params):
        with closing(sqlite3.connect(self.yushang_db)) as yushang_db, yushang_db:
            return yushang_db.execute(yushang_command, yushang_params).fetchall()

    def _yushang_action(self, yushang_action, **yushang_fields):
        return self.yushang_app.action(dict(action=yushang_action, **yushang_fields))

    def _yushang_model(self, yushang_name, **yushang_fields):
        return self._yushang_action('model.save', name=yushang_name, model=yushang_name,
            base_url='https://fixture.invalid/v1', api_key=_YUSHANG_KEY, remember_key=False,
            concurrency=1, **yushang_fields)['id']

    def _yushang_mark(self, yushang_db, yushang_id):
        yushang_db.execute('INSERT INTO yushang_fixture_reservations VALUES(?)', (yushang_id,))

    def _yushang_once(self, yushang_lock=None, *, yushang_model='', yushang_deadline=None,
                      yushang_validate=lambda yushang_content: yushang_content, yushang_input='{}', yushang_mark=None):
        return self.yushang_app.yushang_briefing_once('premarket', yushang_model, 'fixture instructions', yushang_input, 2,
            yushang_mark or self._yushang_mark, yushang_validate,
            yushang_route_lock=yushang_lock, yushang_deadline=yushang_deadline)

    def _yushang_test_annotation(self):
        return self._yushang_action('test', title='虚构标题', summary='虚构摘要', prompt='虚构规则 {{title}}')

    @staticmethod
    def _yushang_chat(yushang_result=_YUSHANG_BRIEF, *, yushang_finish='stop', **yushang_message):
        yushang_content = yushang_result if isinstance(yushang_result, str) else json.dumps(yushang_result)
        return {'choices': [{'finish_reason': yushang_finish, 'message': {'content': yushang_content, **yushang_message}}],
                'usage': {'prompt_tokens': 12, 'completion_tokens': 7}}

    def _yushang_reply(self, yushang_status, yushang_payload):
        yushang_response = MagicMock()
        yushang_response.status = yushang_status
        yushang_response.__enter__.return_value = yushang_response
        if isinstance(yushang_payload, Exception):
            yushang_response.read.side_effect = yushang_payload
        elif isinstance(yushang_payload, bytes):
            yushang_response.read.return_value = yushang_payload
        else:
            yushang_response.read.return_value = json.dumps(yushang_payload).encode()
        self.yushang_conn.getresponse.return_value = yushang_response
        return yushang_response

    def _yushang_logs(self):
        return self._yushang_sql('SELECT task,model,protocol,status,input_tokens,output_tokens,error,count '
                                 'FROM yushang_ai_logs ORDER BY id')

    def _yushang_assert_failure(self, yushang_message, **yushang_options):
        yushang_active = self.yushang_app.state()['scheduler']['active']
        with self.assertRaises(RuntimeError) as yushang_caught:
            self._yushang_once(**yushang_options)
        self.assertEqual(str(yushang_caught.exception), yushang_message)
        self.assertTrue(yushang_caught.exception.__context__ is None or yushang_caught.exception.__suppress_context__)
        self.assertEqual(self.yushang_app.state()['scheduler']['active'], yushang_active)

    def test_yushang_budget_preserves_total_and_seeds_old_shared_rows_without_schema_change(self):
        yushang_schema = self._yushang_sql('SELECT name,sql FROM sqlite_master ORDER BY name')
        self._yushang_action('settings', daily_limit=2)
        yushang_day = self.yushang_clock.date().isoformat()
        self._yushang_sql('INSERT INTO yushang_ai_daily VALUES(?,2)', yushang_day)
        self._yushang_sql("INSERT INTO yushang_ai_logs(at,task,model,protocol,status,count) "
                          "VALUES(?,'briefing_postmarket','old-model','openai_chat','success',8)", yushang_day + 'T00:00:00Z')
        self._yushang_reply(200, self._yushang_chat(_YUSHANG_ANNOTATION))
        self.assertEqual(self._yushang_test_annotation()['result']['summary'], '虚构标注')
        with self.assertRaisesRegex(ValueError, '今日 AI 调用额度'):
            self._yushang_test_annotation()
        self._yushang_reply(200, self._yushang_chat())
        self.assertEqual(self._yushang_once(), _YUSHANG_BRIEF)
        self.assertEqual(self._yushang_once([]), (_YUSHANG_BRIEF, True))
        with self.assertRaisesRegex(ValueError, '今日 AI 调用额度'):
            self._yushang_test_annotation()
        self.assertEqual(self.yushang_app.state()['today_calls'], 5)
        self.assertEqual(self._yushang_sql('SELECT * FROM yushang_ai_daily ORDER BY 1'), [(yushang_day, 5), ('briefing:'+yushang_day, 3)])
        self.assertEqual(self._yushang_sql('SELECT name,sql FROM sqlite_master ORDER BY name'), yushang_schema)
        self.assertEqual(self._yushang_logs()[-2:], [('briefing_premarket', yushang_model, 'openai_chat', 'success', 12, 7, None, 2)
                                                     for yushang_model in ('fixture-a', 'fixture-b')])
        self.assertEqual(self.yushang_conn.request.call_count, 3)
        self.yushang_clock += timedelta(days=1)
        self._yushang_reply(200, self._yushang_chat(_YUSHANG_ANNOTATION))
        self.assertEqual(self.yushang_app.state()['today_calls'], 0)
        self._yushang_test_annotation()
        self.assertEqual(self.yushang_app.state()['today_calls'], 1)

    def test_yushang_old_brief_count_survives_retention_and_restart(self):
        self._yushang_action('settings', daily_limit=202)
        yushang_day = self.yushang_clock.date().isoformat()
        self._yushang_sql('INSERT INTO yushang_ai_daily VALUES(?,201)', yushang_day)
        self._yushang_sql('''WITH RECURSIVE yushang_n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM yushang_n WHERE i<201)
            INSERT INTO yushang_ai_logs(at,task,model,protocol,status,count)
            SELECT ?,CASE i WHEN 1 THEN 'briefing_postmarket' ELSE 'annotation' END,'old-model','openai_chat','success',1
            FROM yushang_n''', yushang_day + 'T00:00:00Z')
        self.assertEqual(self._yushang_once(), _YUSHANG_BRIEF)
        self.assertEqual(self._yushang_sql("SELECT COUNT(*) FROM yushang_ai_logs WHERE task='briefing_postmarket'"), [(0,)])
        self.yushang_app = yushang_ai.YushangAI(self.yushang_db, self.yushang_stop, lambda *_: None, restore_keys=False)
        for yushang_id in (self.yushang_a, self.yushang_b):
            self._yushang_action('model.save', id=yushang_id, api_key=_YUSHANG_KEY, remember_key=False)
        self._yushang_reply(200, self._yushang_chat(_YUSHANG_ANNOTATION))
        for _ in range(2):
            self._yushang_test_annotation()
        with self.assertRaisesRegex(ValueError, '今日 AI 调用额度'):
            self._yushang_test_annotation()
        self.assertEqual(self.yushang_app.state()['today_calls'], 204)
        self.assertEqual(self._yushang_sql('SELECT * FROM yushang_ai_daily ORDER BY 1'), [(yushang_day, 204), ('briefing:'+yushang_day, 2)])

    def test_yushang_connect_read_and_http_timeouts_release_and_retry_same_pinned_model(self):
        yushang_lock = []
        self.yushang_conn.connect.side_effect = TimeoutError(_YUSHANG_PRIVATE)
        self._yushang_assert_failure(_YUSHANG_TIMEOUT, yushang_lock=yushang_lock)
        self.yushang_conn.request.assert_not_called()
        self.yushang_conn.connect.side_effect = None
        yushang_response = self._yushang_reply(200, TimeoutError(_YUSHANG_PRIVATE))
        self._yushang_assert_failure(_YUSHANG_TIMEOUT, yushang_lock=yushang_lock)
        yushang_response.read.assert_called_once()
        for yushang_status in (408, 504):
            self._yushang_reply(yushang_status, {'message': _YUSHANG_PRIVATE})
            self._yushang_assert_failure(_YUSHANG_TIMEOUT, yushang_lock=yushang_lock)
        self._yushang_reply(200, self._yushang_chat())
        self.assertEqual(self._yushang_once(yushang_lock, yushang_deadline=time.monotonic()+30), (_YUSHANG_BRIEF, True))
        self.assertEqual(self.yushang_conn.connect.call_count, 5)
        self.assertEqual(self.yushang_conn.request.call_count, 4)
        self.assertEqual(self.yushang_conn.close.call_count, 5)
        self.assertEqual(self._yushang_sql('SELECT model FROM yushang_fixture_reservations'), [(self.yushang_a,)] * 5)
        for yushang_call in self.yushang_conn.request.call_args_list:
            yushang_payload = json.loads(yushang_call.args[2])
            self.assertEqual(yushang_payload['model'], 'fixture-a')
            self.assertNotIn('response_format', yushang_payload)
        self.assertEqual([r[3:7] for r in self._yushang_logs()], [('failed', None, None, _YUSHANG_TIMEOUT)]*4 + [('success', 12, 7, None)])
        self.assertEqual(self.yushang_app._yushang_cooldown, {})

    def test_yushang_mock_request_entrance_classifies_timeout_and_not_other_exceptions(self):
        yushang_lock = []
        yushang_cases = [(TimeoutError(_YUSHANG_PRIVATE), _YUSHANG_TIMEOUT),
            (ValueError('模型请求失败（HTTP 408）。'), _YUSHANG_TIMEOUT),
            (HTTPError('https://fixture.invalid/', 504, _YUSHANG_PRIVATE, {}, BytesIO(b'')), _YUSHANG_TIMEOUT),
            (ValueError('模型请求失败（HTTP 402）。'), _YUSHANG_QUOTA),
            (RuntimeError(_YUSHANG_TIMEOUT), '模型调用失败，请检查设置后重试。')]
        for yushang_exc, yushang_error in yushang_cases:
            with self.subTest(yushang_exc=yushang_exc), patch.object(yushang_ai, '_yushang_request', side_effect=yushang_exc) as yushang_request:
                self._yushang_assert_failure(yushang_error, yushang_lock=yushang_lock)
                yushang_request.assert_called_once()
        self.yushang_wire.assert_not_called()
        self.assertEqual([r[6] for r in self._yushang_logs()], [r[1] for r in yushang_cases])

    def test_yushang_quota_structured_timeout_and_plain_429_do_not_leak(self):
        yushang_cases = [(402, {'message': _YUSHANG_PRIVATE}, _YUSHANG_QUOTA),
            (429, {'error': {'code': 'insufficient_quota', 'message': _YUSHANG_PRIVATE}}, _YUSHANG_QUOTA),
            (403, {'error': {'type': 'insufficient_balance', 'message': _YUSHANG_PRIVATE}}, _YUSHANG_QUOTA),
            (200, {'error': {'code': 'insufficient_balance', 'message': _YUSHANG_PRIVATE},
                   'usage': {'input_tokens': 4, 'output_tokens': 0}}, _YUSHANG_QUOTA),
            (502, {'error': {'code': 'upstream_timeout', 'message': _YUSHANG_PRIVATE}}, _YUSHANG_TIMEOUT),
            (429, {'error': {'code': 'rate_limit_exceeded', 'message': 'insufficient_quota '+_YUSHANG_PRIVATE}},
             '模型请求失败（HTTP 429）。'),
            (429, TimeoutError(_YUSHANG_PRIVATE), '模型请求失败（HTTP 429）。')]
        for yushang_status, yushang_payload, yushang_error in yushang_cases:
            with self.subTest(yushang_status=yushang_status, yushang_payload=yushang_payload):
                self.yushang_clock += timedelta(minutes=10)
                self._yushang_reply(yushang_status, yushang_payload)
                self._yushang_assert_failure(yushang_error, yushang_lock=[], yushang_model=self.yushang_a)
        self.assertEqual(self.yushang_conn.request.call_count, len(yushang_cases))
        self.assertEqual([r[6] for r in self._yushang_logs()], [r[2] for r in yushang_cases])
        self.assertEqual(self._yushang_logs()[3][4:6], (4, 0))
        self.assertNotIn(_YUSHANG_PRIVATE, str(self.yushang_app.state()))
        self.assertNotIn(_YUSHANG_KEY, str(self.yushang_app.state()))

    def test_yushang_keeps_shared_interval_and_per_model_and_global_slots(self):
        self._yushang_action('settings', interval_seconds=3)
        yushang_lock = []
        self._yushang_once(yushang_lock)
        with self.assertRaisesRegex(ValueError, '调用间隔未到'):
            self._yushang_test_annotation()
        self._yushang_assert_failure('AI 调用间隔未到，请稍后再试。', yushang_lock=yushang_lock,
                                     yushang_deadline=time.monotonic()+0.5)
        self.assertEqual(self.yushang_conn.request.call_count, 1)

        def yushang_wait(yushang_seconds):
            self.yushang_clock += timedelta(seconds=yushang_seconds)
            self.assertEqual(self.yushang_app.state()['scheduler']['active'], 0)
            return False

        with patch.object(self.yushang_stop, 'wait', side_effect=yushang_wait) as yushang_wait_mock:
            self.assertEqual(self._yushang_once(yushang_lock), (_YUSHANG_BRIEF, True))
            self.assertEqual(yushang_wait_mock.call_count, 3)
        self._yushang_action('settings', interval_seconds=0)
        yushang_answer = self.yushang_conn.getresponse.return_value

        def yushang_check_slots():
            self.assertEqual(self.yushang_app.state()['scheduler']['active'], 1)
            self._yushang_assert_failure('指定简报模型不可用，本期未改投。', yushang_model=self.yushang_a)
            self._yushang_action('settings', global_limit=1)
            self._yushang_assert_failure('总并发已满，请稍后再试。', yushang_model=self.yushang_b)
            return yushang_answer

        with patch.object(self.yushang_conn, 'getresponse', side_effect=yushang_check_slots):
            self.assertEqual(self._yushang_once(yushang_lock), (_YUSHANG_BRIEF, True))
        self.assertEqual(self.yushang_conn.request.call_count, 3)
        self.assertEqual(self.yushang_app.state()['scheduler']['active'], 0)

    def test_yushang_claim_and_log_failures_take_priority_over_timeout(self):
        def yushang_broken_mark(yushang_db, yushang_id):
            self._yushang_mark(yushang_db, yushang_id)
            raise TimeoutError(_YUSHANG_PRIVATE)

        self._yushang_assert_failure(_YUSHANG_RESERVE_FAILURE, yushang_mark=yushang_broken_mark)
        self.yushang_wire.assert_not_called()
        self.assertEqual(self._yushang_sql('SELECT model FROM yushang_fixture_reservations'), [])
        self.assertEqual(self.yushang_app.state()['today_calls'], 0)
        for yushang_lock, yushang_status in (([], 504), (None, 408), ([], 200)):
            self._yushang_reply(yushang_status, self._yushang_chat())
            with patch.object(self.yushang_app, '_yushang_log_finish', side_effect=TimeoutError(_YUSHANG_PRIVATE)), \
                    self.assertLogs('yushang_ai', level='WARNING') as yushang_logs:
                self._yushang_assert_failure(_YUSHANG_LOG_FAILURE, yushang_lock=yushang_lock)
            self.assertNotIn(_YUSHANG_PRIVATE, str(yushang_logs.output))
        self.assertEqual(self.yushang_app.state()['today_calls'], 3)
        self.assertEqual([r[3] for r in self._yushang_logs()], ['running']*3)
        self.assertEqual(self.yushang_conn.request.call_count, 3)

    def test_yushang_reservation_commit_failure_rolls_back_and_prevents_model_request(self):
        yushang_normal_db = self.yushang_app._yushang_db
        yushang_lock = []
        with closing(yushang_normal_db()) as yushang_db:
            yushang_conn = MagicMock(wraps=yushang_db)
            yushang_conn.commit.side_effect = sqlite3.OperationalError(_YUSHANG_PRIVATE)
            with patch.object(self.yushang_app, '_yushang_db', side_effect=[yushang_normal_db(), yushang_conn, yushang_normal_db()]):
                self._yushang_assert_failure(_YUSHANG_RESERVE_FAILURE, yushang_lock=yushang_lock)
            yushang_conn.commit.assert_called_once()
        self.yushang_wire.assert_not_called()
        self.assertEqual(yushang_lock, [])
        self.assertEqual(self._yushang_sql('SELECT * FROM yushang_fixture_reservations'), [])
        self.assertEqual(self._yushang_sql('SELECT * FROM yushang_ai_daily'), [])
        self.assertEqual(self._yushang_logs(), [])

    def test_yushang_log_commit_failure_keeps_running_reservation(self):
        self._yushang_reply(504, {})
        yushang_normal_db = self.yushang_app._yushang_db
        yushang_commit = Mock(side_effect=sqlite3.OperationalError(_YUSHANG_PRIVATE))
        yushang_log_conn = yushang_normal_db()
        yushang_context = MagicMock(wraps=yushang_log_conn)
        yushang_context.__exit__.side_effect = yushang_commit
        yushang_open_count = 0

        def yushang_open():
            nonlocal yushang_open_count
            yushang_open_count += 1
            return yushang_context if yushang_open_count == 3 else yushang_normal_db()

        with patch.object(self.yushang_app, '_yushang_db', side_effect=yushang_open), \
                self.assertLogs('yushang_ai', level='WARNING'):
            self._yushang_assert_failure(_YUSHANG_LOG_FAILURE, yushang_lock=[])
        yushang_commit.assert_called_once()
        self.assertEqual(self._yushang_logs()[0][3:7], ('running', None, None, None))
        self.yushang_conn.request.assert_called_once()

    def test_yushang_sanitizes_callback_errors_and_keys_but_preserves_usage_and_result(self):
        self.assertEqual(YUSHANG_VALIDATION_ERRORS, {_YUSHANG_EMPTY_BODY, _YUSHANG_TOOL_ERROR, _YUSHANG_RESPONSE_ERROR})
        self._yushang_assert_failure(_YUSHANG_TOOL_ERROR, yushang_lock=[],
                                     yushang_validate=Mock(side_effect=ValueError(_YUSHANG_TOOL_ERROR)))
        self._yushang_assert_failure(_YUSHANG_RESPONSE_ERROR, yushang_lock=[],
                                     yushang_validate=Mock(side_effect=ValueError(_YUSHANG_PRIVATE)))
        self._yushang_assert_failure('模型调用失败，请检查设置后重试。', yushang_lock=[],
                                     yushang_validate=Mock(side_effect=TimeoutError(_YUSHANG_PRIVATE)))
        self._yushang_assert_failure('简报输入包含模型密钥，未发送。', yushang_input=_YUSHANG_KEY)
        self._yushang_reply(200, self._yushang_chat('## 模拟模型密钥回显\n\n' + _YUSHANG_KEY))
        self._yushang_assert_failure('简报响应包含敏感内容，已丢弃。', yushang_lock=[])
        self._yushang_reply(200, {'choices': [{'message': {'content': _YUSHANG_BRIEF}}]})
        self.assertEqual(self._yushang_once([]), (_YUSHANG_BRIEF, False))
        self.assertEqual(self._yushang_once(), _YUSHANG_BRIEF)
        self.assertEqual([r[3:6] for r in self._yushang_logs()], [('failed', 12, 7)]*4+[('success', None, None)]*2)
        self.assertNotIn(_YUSHANG_PRIVATE, str(self._yushang_logs()))
        self.assertNotIn(_YUSHANG_KEY, str(self._yushang_logs()))

    def test_yushang_chat_and_responses_keep_text_mode_and_usage(self):
        for yushang_protocol, yushang_path, yushang_payload, yushang_tokens in (
                ('openai_chat', '/v1/chat/completions', self._yushang_chat(), (12, 7)),
                ('vllm_chat', '/v1/chat/completions', self._yushang_chat(), (12, 7)),
                ('openai_responses', '/v1/responses', {'status': 'completed', 'output_text': _YUSHANG_BRIEF,
                 'usage': {'input_tokens': 17, 'output_tokens': 8}}, (17, 8))):
            with self.subTest(protocol=yushang_protocol):
                yushang_id = self._yushang_model('fixture-' + yushang_protocol, protocol=yushang_protocol)
                self._yushang_reply(200, yushang_payload)
                self.assertEqual(self._yushang_once([], yushang_model=yushang_id), (_YUSHANG_BRIEF, True))
                self.assertEqual(self.yushang_conn.request.call_args.args[1], yushang_path)
                yushang_outbound = json.loads(self.yushang_conn.request.call_args.args[2])
                self.assertNotIn('response_format', yushang_outbound)
                self.assertNotIn('format', yushang_outbound.get('text', {}))
                self.assertEqual(self._yushang_logs()[-1][2:7], (yushang_protocol, 'success', *yushang_tokens, None))
        self.assertEqual(self.yushang_conn.request.call_count, 3)

    def test_yushang_wire_errors_never_pass_truncated_or_corrupt_text_to_the_writer(self):
        yushang_responses = self._yushang_model('fixture-responses', protocol='openai_responses')
        for yushang_model, yushang_status, yushang_payload, yushang_error in (
                (self.yushang_a, 200, self._yushang_chat(' \n\t '), _YUSHANG_RESPONSE_ERROR),
                (self.yushang_a, 200, self._yushang_chat(yushang_finish='length'), _YUSHANG_RESPONSE_ERROR),
                (self.yushang_a, 200, self._yushang_chat(tool_calls=[{'function': {'name': 'other'}}]), _YUSHANG_RESPONSE_ERROR),
                (self.yushang_a, 200, self._yushang_chat(content={'text': _YUSHANG_BRIEF}), _YUSHANG_RESPONSE_ERROR),
                (self.yushang_a, 200, b'{"choices":', _YUSHANG_RESPONSE_ERROR),
                (yushang_responses, 200, {'status': 'incomplete', 'output_text': _YUSHANG_BRIEF}, _YUSHANG_RESPONSE_ERROR),
                (yushang_responses, 200, {'status': 'completed', 'output_text': _YUSHANG_BRIEF,
                 'output': [{'type': 'function_call', 'name': 'other'}]}, _YUSHANG_RESPONSE_ERROR),
                (self.yushang_a, 400, {'error': {'message': _YUSHANG_PRIVATE}}, '模型请求失败（HTTP 400）。'),
                (self.yushang_a, 422, {'error': {'message': _YUSHANG_PRIVATE}}, '模型请求失败（HTTP 422）。')):
            with self.subTest(status=yushang_status, payload=yushang_payload):
                self._yushang_reply(yushang_status, yushang_payload)
                yushang_validate = Mock(return_value='not a publication')
                self._yushang_assert_failure(yushang_error, yushang_lock=[], yushang_model=yushang_model,
                                             yushang_validate=yushang_validate)
                yushang_validate.assert_not_called()
                self.assertEqual(self._yushang_logs()[-1][3:7:3], ('failed', yushang_error))
        self.assertEqual(self.yushang_conn.request.call_count, 9)
        self.assertNotIn(_YUSHANG_PRIVATE, str(self._yushang_logs()))


if __name__ == '__main__':
    unittest.main()

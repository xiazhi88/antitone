"""Shared briefings use per-request SQLite scopes and never generate on reads."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch

import yushang_briefing as yushang_module
from yushang_briefing import YushangBriefing, yushang_briefing_request
from yushang_collector import yushang_init_db

_YUSHANG_KIND = 'premarket'
_YUSHANG_DAY = '2026-12-13'
_YUSHANG_REPORT = json.dumps({'sections': [{'heading': '报道', 'entries': [
    {'text': '模拟简报正文', 'refs': ['N01']}]}]}, ensure_ascii=False)


class YushangFakeBriefingAI:
    def __init__(self, yushang_path):
        self.yushang_path = yushang_path
        self.yushang_inputs = []
        self.yushang_before_mark_error = False
        self.yushang_after_mark_error = False

    def yushang_briefing_once(self, yushang_kind, yushang_model, yushang_system, yushang_input, yushang_count,
                              yushang_mark, yushang_validate, *, yushang_route_lock=None, yushang_deadline=None):
        if self.yushang_before_mark_error:
            raise RuntimeError('指定简报模型不可用，本期未改投。')
        with closing(sqlite3.connect(self.yushang_path)) as yushang_conn, yushang_conn:
            yushang_mark(yushang_conn, 'fixture-model')
        if yushang_route_lock is not None and not yushang_route_lock:
            yushang_route_lock.append('fixture-model')
        self.yushang_inputs.append(json.loads(yushang_input)['news'])
        if self.yushang_after_mark_error:
            raise RuntimeError('模型请求超时。')
        if 'news_cutoff' in json.loads(yushang_input):
            yushang_row = {'text': '若交付兑现，关注订单是否进一步传导。', 'refs': ['N01']}
            return yushang_validate(json.dumps({'final': {'transmission': [yushang_row], 'counter': [
                {'text': '尚待验证是否只是短时集中补货。', 'refs': ['N01']}], 'watch': [
                {'text': '关注后续交付与客户确认。', 'refs': ['N01']}]}})), True
        return yushang_validate(_YUSHANG_REPORT), True

    def yushang_check_briefing_settings(self, yushang_fields):
        pass


class YushangFakeShared:
    def __init__(self, yushang_path, yushang_now, yushang_ids, *, yushang_view=True):
        self.yushang_path = yushang_path
        self.yushang_now = yushang_now
        self.yushang_ids = set(yushang_ids)
        self.yushang_view = yushang_view
        self.yushang_connections = []
        self.yushang_unscoped_reads = []

    def connect(self):
        yushang_conn = sqlite3.connect(self.yushang_path.as_uri() + '?mode=ro', uri=True)
        self.yushang_connections.append(yushang_conn)
        yushang_conn.row_factory = sqlite3.Row
        yushang_conn.execute('BEGIN')
        if self.yushang_view:
            yushang_conn.execute('CREATE TEMP TABLE yushang_grants (yushang_id TEXT PRIMARY KEY)')
            yushang_conn.executemany('INSERT INTO temp.yushang_grants VALUES(?)', ((i,) for i in self.yushang_ids))
            yushang_conn.create_function('yushang_floor', 0, lambda: yushang_module._yushang_iso(
                self.yushang_now() - timedelta(days=30)))
            yushang_conn.execute('''CREATE TEMP VIEW yushang_news AS SELECT n.yushang_id FROM main.yushang_news n
                JOIN yushang_grants g ON g.yushang_id=n.yushang_id WHERE n.yushang_published_at>=yushang_floor()''')

        def yushang_authorize(yushang_op, yushang_table, yushang_column, yushang_db, yushang_source):
            if (yushang_op == sqlite3.SQLITE_READ and yushang_db == 'main' and yushang_table == 'yushang_news'
                    and yushang_source != 'yushang_news'):
                self.yushang_unscoped_reads.append(yushang_column)
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK

        yushang_conn.set_authorizer(yushang_authorize)
        yushang_conn.execute('PRAGMA query_only=ON')
        return yushang_conn


class YushangSharedBriefTest(unittest.TestCase):
    def setUp(self):
        yushang_dir = tempfile.TemporaryDirectory()
        self.addCleanup(yushang_dir.cleanup)
        self.yushang_path = Path(yushang_dir.name) / 'fixture.sqlite3'
        yushang_init_db(self.yushang_path)
        self.yushang_now = datetime.fromisoformat(_YUSHANG_DAY + 'T07:35:00+08:00')
        yushang_clock = patch.object(yushang_module, '_yushang_now', side_effect=lambda: self.yushang_now)
        yushang_clock.start()
        self.addCleanup(yushang_clock.stop)
        self.yushang_ai = YushangFakeBriefingAI(self.yushang_path)
        self.yushang_app = YushangBriefing(self.yushang_path, self.yushang_ai, threading.Event())
        self.yushang_app._yushang_dispatch = lambda yushang_work: self.yushang_app._yushang_run(*yushang_work)

    def _yushang_sql(self, yushang_sql, *yushang_params):
        with closing(sqlite3.connect(self.yushang_path)) as yushang_conn, yushang_conn:
            return yushang_conn.execute(yushang_sql, yushang_params).fetchall()

    def _yushang_news(self, yushang_id, yushang_minutes=60):
        yushang_at = yushang_module._yushang_iso(self.yushang_now - timedelta(minutes=yushang_minutes))
        with closing(sqlite3.connect(self.yushang_path)) as yushang_conn, yushang_conn:
            yushang_seq = yushang_conn.execute('INSERT INTO yushang_news VALUES(NULL,?,?,?,?,?,?)',
                (yushang_id, '模拟标题', yushang_at, '模拟来源', 'https://example.org/' + yushang_id, '模拟摘要')).lastrowid
            yushang_conn.execute('INSERT INTO yushang_provenance VALUES(?,?,?,?)',
                                 (yushang_seq, 's-fixture', 'zh', yushang_at))

    def _yushang_generate(self):
        return self.yushang_app.action({'action': 'generate', 'type': _YUSHANG_KIND, 'confirm': True})

    def _yushang_scope(self, *yushang_ids, yushang_view=True):
        return YushangFakeShared(self.yushang_path, lambda: self.yushang_now, yushang_ids, yushang_view=yushang_view)

    def _yushang_get(self, yushang_query='', *, yushang_scope=None, yushang_history=False):
        # A nonexistent normal DB path verifies shared reads only use the connection supplied by the caller.
        yushang_path = self.yushang_path if yushang_scope is None else self.yushang_path.with_name('never-open.sqlite3')
        return yushang_briefing_request(yushang_path, '/v1/briefing' + ('/history' if yushang_history else ''),
                                       yushang_query, yushang_shared=yushang_scope)

    def _yushang_legacy(self, yushang_day):
        yushang_generated = yushang_day + 'T00:00:00Z'
        # Positional INSERT used by an older writer has exactly the original 13 columns.
        self._yushang_sql('INSERT INTO yushang_briefings VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', yushang_day,
            _YUSHANG_KIND, 'success', '旧版简报 [来源1](news:visible)', yushang_generated, None,
            yushang_generated, 'manual', yushang_generated, 'fixture-model', '[{"id":"visible"}]', 1, 1)

    def test_yushang_all_inputs_required_and_public_fields_unchanged(self):
        self._yushang_news('visible', 30)
        self._yushang_news('uncited', 60)
        self.assertTrue(self._yushang_generate()['queued'])
        self.assertEqual([i['id'] for i in self.yushang_ai.yushang_inputs[0]], ['N01', 'N02'])
        self.assertEqual(self._yushang_sql('SELECT yushang_input_ids FROM yushang_briefing_inputs'),
                         [('["visible","uncited"]',)])
        yushang_record = self._yushang_get()
        self.assertEqual(set(yushang_record), {'type', 'date', 'text', 'generated_at'})
        self.assertNotIn('news:', yushang_record['text'])
        self.assertIn('模拟简报正文', yushang_record['text'])
        self.assertEqual([v['id'] for v in self.yushang_app.state()['items'][0]['evidence']], ['visible', 'uncited'])
        self.assertNotIn('uncited', yushang_record['text'])
        yushang_scope = self._yushang_scope('visible', 'uncited')
        for yushang_query in ('', 'date=' + _YUSHANG_DAY, 'latest=true'):
            self.assertEqual(self._yushang_get(yushang_query, yushang_scope=yushang_scope), yushang_record)
        self.assertEqual(self._yushang_get('limit=1', yushang_scope=yushang_scope, yushang_history=True),
                         {'items': [yushang_record]})
        yushang_scope.yushang_ids.remove('uncited')  # revoke between requests
        for yushang_query in ('', 'date=' + _YUSHANG_DAY, 'latest=true'):
            self.assertIsNone(self._yushang_get(yushang_query, yushang_scope=yushang_scope))
        self.assertEqual(self._yushang_get('limit=1', yushang_scope=yushang_scope, yushang_history=True), {'items': []})
        self.assertEqual(yushang_scope.yushang_unscoped_reads, [])
        for yushang_conn in yushang_scope.yushang_connections:
            with self.assertRaises(sqlite3.ProgrammingError):
                yushang_conn.execute('SELECT 1')
        self.assertFalse(self._yushang_generate()['queued'])
        self.assertEqual(len(self.yushang_ai.yushang_inputs), 1)

    def test_yushang_deep_keeps_full_candidate_authorization_not_just_visible_citations(self):
        self.yushang_app = YushangBriefing(self.yushang_path, self.yushang_ai, threading.Event(),
                                           yushang_deep=True, yushang_tool_factory=lambda *args: None)
        self.yushang_app._yushang_dispatch = lambda yushang_work: self.yushang_app._yushang_run(*yushang_work)
        self._yushang_news('deep-visible', 30)
        self._yushang_news('deep-uncited', 60)
        self.assertTrue(self._yushang_generate()['queued'])
        self.assertEqual(self._yushang_sql('SELECT yushang_input_ids FROM yushang_briefing_inputs'),
                         [('[' + ','.join(json.dumps(v) for v in ('deep-visible', 'deep-uncited')) + ']',)])
        yushang_record = self._yushang_get()
        self.assertEqual(set(yushang_record), {'type', 'date', 'text', 'generated_at'})
        self.assertNotIn('news:', yushang_record['text'])
        self.assertNotIn('[来源', yushang_record['text'])
        self.assertEqual({'deep-visible', 'deep-uncited'}, {r['id'] for r in self.yushang_app.state()['items'][0]['evidence']})
        self.assertNotIn('news:deep-uncited', yushang_record['text'])
        self.assertNotIn('https://', yushang_record['text'])
        yushang_scope = self._yushang_scope('deep-visible', 'deep-uncited')
        self.assertEqual(self._yushang_get(yushang_scope=yushang_scope), yushang_record)
        yushang_scope.yushang_ids.remove('deep-uncited')
        self.assertIsNone(self._yushang_get(yushang_scope=yushang_scope))
        self.assertEqual(self._yushang_get(yushang_scope=yushang_scope, yushang_history=True), {'items': []})
        self.assertEqual(yushang_scope.yushang_unscoped_reads, [])
        self.assertEqual(len(self.yushang_ai.yushang_inputs), 1)

    def test_yushang_latest_and_limit_skip_hidden_legacy_and_expired_rows(self):
        self.yushang_now -= timedelta(days=31)
        self._yushang_news('expired')
        self._yushang_generate()
        self.yushang_now += timedelta(days=28)
        self._yushang_news('visible')
        self._yushang_generate()
        yushang_visible = self._yushang_get()
        self.yushang_now += timedelta(days=3)
        self._yushang_news('hidden')
        self._yushang_generate()
        yushang_legacy_day = self.yushang_now.astimezone(timezone.utc).date().isoformat()
        self._yushang_legacy(yushang_legacy_day)
        yushang_scope = self._yushang_scope('visible', 'expired')
        self.assertIsNotNone(self._yushang_get('date=' + yushang_legacy_day))
        self.assertIsNone(self._yushang_get('date=' + yushang_legacy_day, yushang_scope=yushang_scope))
        self.assertEqual(self._yushang_get('latest=true', yushang_scope=yushang_scope), yushang_visible)
        for yushang_limit in (1, 30):
            self.assertEqual(self._yushang_get(f'limit={yushang_limit}', yushang_scope=yushang_scope, yushang_history=True),
                             {'items': [yushang_visible]})
        self.assertEqual(len(self._yushang_get(yushang_history=True)['items']), 4)
        self.yushang_now += timedelta(days=31)
        self.assertIsNone(self._yushang_get('latest=true', yushang_scope=yushang_scope))
        self.assertEqual(self._yushang_get(yushang_scope=yushang_scope, yushang_history=True), {'items': []})
        self.assertEqual(len(self.yushang_ai.yushang_inputs), 3)

    def test_yushang_old_database_and_missing_scope_view_fail_closed(self):
        self._yushang_news('visible')
        self._yushang_generate()
        yushang_scope = self._yushang_scope('visible', yushang_view=False)
        self.assertIsNone(self._yushang_get('latest=true', yushang_scope=yushang_scope))
        self.assertEqual(yushang_scope.yushang_unscoped_reads, [])
        self._yushang_sql('DROP TABLE yushang_briefing_inputs')  # fixture simulates an unmigrated archive
        self.assertIsNotNone(self._yushang_get())
        self.assertEqual(self._yushang_get(yushang_scope=self._yushang_scope('visible'), yushang_history=True),
                         {'items': []})

    def test_yushang_stale_or_damaged_proof_does_not_publish(self):
        self._yushang_news('visible', 30)
        self._yushang_news('uncited', 60)
        self._yushang_generate()
        yushang_scope = self._yushang_scope('visible', 'uncited')
        self.assertIsNotNone(self._yushang_get(yushang_scope=yushang_scope))
        for yushang_table, yushang_field, yushang_bad in (
            ('yushang_briefings', 'text', '另一篇正文'), ('yushang_briefings', 'generated_at', '2026-12-13T00:00:00Z'),
            ('yushang_briefings', 'yushang_attempt', 2), ('yushang_briefings', 'evidence', '[]'),
            ('yushang_briefing_inputs', 'yushang_input_ids', '["visible"]'),
            ('yushang_briefing_inputs', 'yushang_input_ids', ''), ('yushang_briefing_inputs', 'yushang_input_ids', '[]'),
            ('yushang_briefing_inputs', 'yushang_digest', 'mismatch'),
        ):
            with self.subTest(yushang_field=yushang_field, yushang_bad=yushang_bad):
                yushang_original = self._yushang_sql(f'SELECT {yushang_field} FROM {yushang_table}')[0][0]
                self._yushang_sql(f'UPDATE {yushang_table} SET {yushang_field}=?', yushang_bad)
                self.assertIsNone(self._yushang_get(yushang_scope=yushang_scope))
                self.assertIsNotNone(self._yushang_get())
                self._yushang_sql(f'UPDATE {yushang_table} SET {yushang_field}=?', yushang_original)
        self.assertIsNotNone(self._yushang_get(yushang_scope=yushang_scope))

    def test_yushang_unpaid_retry_binds_only_the_successful_attempt(self):
        self._yushang_news('before-retry')
        self.yushang_ai.yushang_before_mark_error = True
        self.assertTrue(self._yushang_generate()['queued'])
        self.assertEqual(self._yushang_sql('SELECT * FROM yushang_briefing_inputs'), [])
        self.assertEqual(self._yushang_sql('SELECT status,yushang_paid FROM yushang_briefings'), [('failed', 0)])
        self.assertIsNone(self._yushang_get(yushang_scope=self._yushang_scope('before-retry')))
        self.yushang_ai.yushang_before_mark_error = False
        self._yushang_news('after-retry', 30)
        _, yushang_work = self.yushang_app._yushang_claim(_YUSHANG_KIND, self.yushang_now, self.yushang_now, yushang_auto=False)
        self.yushang_app._yushang_finish(_YUSHANG_DAY, _YUSHANG_KIND, 1, '旧任务结果', [], None,
                                         yushang_input_ids=['before-retry'])
        self.assertEqual(self._yushang_sql('SELECT * FROM yushang_briefing_inputs'), [])
        self.yushang_app._yushang_run(*yushang_work)
        self.assertEqual(self._yushang_sql('SELECT status,yushang_attempt,yushang_paid FROM yushang_briefings'),
                         [('success', 2, 1)])
        self.assertEqual(self._yushang_sql('SELECT yushang_input_ids FROM yushang_briefing_inputs'),
                         [('["after-retry","before-retry"]',)])
        self.assertIsNotNone(self._yushang_get(yushang_scope=self._yushang_scope('after-retry', 'before-retry')))
        self.assertEqual(len(self.yushang_ai.yushang_inputs), 1)

    def test_yushang_timeout_failure_does_not_publish_or_reopen_claim(self):
        self._yushang_news('visible')
        self.yushang_ai.yushang_after_mark_error = True
        with patch.object(yushang_module, '_YUSHANG_TIMEOUT_DELAYS', (0,) * 5):
            self._yushang_generate()
        self.assertEqual(self._yushang_sql('SELECT status,yushang_paid FROM yushang_briefings'), [('failed', 1)])
        self.assertEqual(self._yushang_sql('SELECT * FROM yushang_briefing_inputs'), [])
        self.assertIsNone(self._yushang_get(yushang_scope=self._yushang_scope('visible')))
        self.assertFalse(self._yushang_generate()['queued'])
        self.assertEqual(len(self.yushang_ai.yushang_inputs), 6)
        self.assertEqual(self._yushang_sql('SELECT yushang_attempt FROM yushang_briefings'), [(1,)])

    def test_yushang_failed_archive_proof_write_rolls_back_success(self):
        self._yushang_news('visible')
        self._yushang_sql("""CREATE TRIGGER yushang_fail_proof BEFORE INSERT ON yushang_briefing_inputs
            BEGIN SELECT RAISE(ABORT,'fixture proof write failed'); END""")
        with self.assertLogs(yushang_module.__name__, level='WARNING'):
            self._yushang_generate()
        self.assertEqual(self._yushang_sql('SELECT status,yushang_paid,text FROM yushang_briefings'), [('running', 1, None)])
        self.assertEqual(self._yushang_sql('SELECT * FROM yushang_briefing_inputs'), [])
        self.assertIsNone(self._yushang_get(yushang_scope=self._yushang_scope('visible')))
        self.assertFalse(self._yushang_generate()['queued'])
        self.assertEqual(len(self.yushang_ai.yushang_inputs), 1)


if __name__ == '__main__':
    unittest.main()

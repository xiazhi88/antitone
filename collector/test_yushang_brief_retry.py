"""Dated retry and preservation with in-memory provider and no external traffic."""
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from unittest.mock import patch

import test_yushang_briefing as yushang_tests


class YushangRetryTests(unittest.TestCase):
    def setUp(self):
        yushang_host = self.host = yushang_tests.YushangBriefingTest()
        self.addCleanup(yushang_host.doCleanups)
        yushang_host.setUp()
        yushang_host._yushang_bind(yushang_host._yushang_model())
        yushang_host._yushang_set_time(16, 10, 15)
        yushang_host._yushang_news(yushang_at='2026-12-15T07:40:00Z')
        yushang_host._yushang_news('late', '2026-12-15T07:50:00Z', yushang_received='2026-12-15T08:10:01Z', yushang_title='不在本期')
        self.factory, self.tools = yushang_host._yushang_deep()
        self.app = yushang_host.yushang_app
        self.sql = yushang_host._yushang_sql
        self.requests = yushang_host.yushang_transport
        self.requests.side_effect = lambda *args: yushang_host._yushang_reply(*args, ' \t\n ')
        yushang_host._yushang_generate('postmarket')
        self.assertEqual(self.item()['status'], 'failed')
        self.assertFalse(self.item()['evidence_only'])
        self.assertEqual(self.item()['error'], '模型未返回兼容的生成响应。')
        self.assertIsNone(self.public())
        self.assertEqual(self.requests.call_count, 1)
        self.legacy = '# 盘后复盘 · 2026-12-15\n\n## 行情证据\n\n观察截止：16:10\n\n## 分析缺口\n\n仅保存材料。'
        self.sql("UPDATE yushang_briefings SET status='success',text=?,error=NULL,generated_at=cutoff_at,evidence=?",
                 self.legacy, json.dumps([{'id':'article-1'}]))
        self.assertTrue(self.item()['evidence_only'])
        self.first = self.public()
        self.assertIn('未完成分析', self.first['text'])
        self.requests.reset_mock()
        self.requests.side_effect = yushang_host._yushang_deep_reply
        yushang_host._yushang_set_time(1, 0, 16)

    def item(self):
        return self.app.state()['items'][0]

    def public(self):
        return self.host._yushang_get('type=postmarket&date=2026-12-15')

    def body(self):
        return dict(action='regenerate', date='2026-12-15', type='postmarket', confirm=True,
                    retry_token=self.item()['retry_token'], supplement=None)

    def test_yushang_old_cutoff_and_replay(self):
        yushang_body = self.body()
        self.assertTrue(self.item()['retryable'])
        self.assertTrue(self.app.action(yushang_body)['queued'])
        with self.assertRaises(ValueError):self.app.action(yushang_body)
        self.assertEqual(self.requests.call_count, 1)
        self.assertNotIn('不在本期', str(self.requests.call_args))
        self.assertEqual(self.public()['date'], '2026-12-15')
        self.assertIn('2026-12-15 16:10:00', self.public()['text'])
        self.assertNotIn('## 分析缺口', self.public()['text'])
        self.assertIsNone(self.host._yushang_get('type=postmarket&date=2026-12-16'))
        self.assertEqual([v['status'] for v in self.item()['retry_history']], ['success', 'evidence'])
        self.assertFalse(self.item()['retryable'])
        self.assertEqual(self.sql('SELECT trigger,yushang_attempt FROM yushang_briefings'), [('regenerate', 2)])
        self.assertEqual(json.loads(self.sql('SELECT previous FROM yushang_briefing_retries WHERE yushang_attempt=1')[0][0])[0]['text'], self.legacy)
        self.assertNotIn('previous', str(self.item()))
        self.assertEqual(self.sql('SELECT yushang_input_ids FROM yushang_briefing_inputs'), [('["article-1"]',)])

    def test_yushang_failed_legacy_and_invalid_requests(self):
        self.sql("UPDATE yushang_briefings SET status='failed',text=NULL,error='首轮失败',generated_at=NULL,evidence='[]'")
        yushang_body = self.body()
        for yushang_delta in [dict(confirm=1), dict(extra=True), dict(retry_token='f'*64), dict(date='2026-12-16'),
                              dict(date=[]), dict(type='midday'), dict(supplement='2026-12-15T09:00:00Z'), dict(supplement=False)]:
            with self.assertRaises(ValueError):self.app.action(dict(yushang_body, **yushang_delta))
        self.requests.assert_not_called()
        self.app.action(yushang_body)
        self.assertEqual(self.item()['retry_history'][1]['error'], '首轮失败')
        self.assertTrue(self.public()['text'].endswith(yushang_tests._YUSHANG_MARKDOWN))

    def test_yushang_duplicate_concurrent_claim_does_not_revoke_first(self):
        yushang_body = self.body()
        yushang_work = []
        self.app._yushang_dispatch = yushang_work.append
        def yushang_submit(_):
            try:return self.app.action(yushang_body)['queued']
            except ValueError:return False
        with ThreadPoolExecutor(5) as yushang_pool:
            self.assertEqual(sum(yushang_pool.map(yushang_submit, range(5))), 1)
        self.assertTrue(self.item()['retry_running'])
        self.assertFalse(self.item()['retryable'])
        self.assertEqual(self.first, self.public())
        self.assertEqual(len(yushang_work), 1)
        self.app._yushang_run(*yushang_work[0])
        self.app._yushang_run(*yushang_work[0])
        self.assertEqual(self.requests.call_count, 1)
        self.assertFalse(self.item()['retry_running'])

    def test_yushang_stop_changed_config_empty_and_expiry(self):
        yushang_body = self.body()
        self.host._yushang_save(postmarket=dict(prompt='审核经营数据'))
        with self.assertRaises(ValueError):self.app.action(yushang_body)
        self.sql('UPDATE yushang_provenance SET received=?', '2026-12-15T08:11:00Z')
        with self.assertRaisesRegex(ValueError, '未调用'):self.app.action(self.body())
        self.host.yushang_at += timedelta(days=30)
        self.assertFalse(self.item()['retryable'])
        self.host.yushang_stop.set()
        with self.assertRaises(ValueError):self.app.action(yushang_body)
        self.requests.assert_not_called()
        self.assertEqual(self.first, self.public())

    def test_yushang_errors_budget_and_stale_claim(self):
        self.requests.side_effect = ConnectionResetError('private fixture network details')
        yushang_old = self.body()
        self.app.action(yushang_old)
        self.assertEqual(self.public(), self.first)
        self.assertEqual(self.item()['retry_history'][0]['status'], 'failed')
        self.assertIn('原记录已保留', self.item()['retry_history'][0]['error'])
        self.assertNotIn('private fixture network details', str(self.item()))
        self.assertEqual(self.requests.call_count, 1)
        self.assertNotEqual(self.body(), yushang_old)
        self.host._yushang_public_ai('settings', daily_limit=1)
        self.requests.side_effect = ValueError('模型请求失败（HTTP 402）。')
        self.app.action(self.body())
        self.assertTrue(self.item()['retry_history'][0]['call_reserved'])
        self.assertIn('余额', self.item()['retry_history'][0]['error'])
        self.assertEqual(self.requests.call_count, 2)
        self.assertEqual(self.first, self.public())
        self.app._yushang_dispatch = lambda _: None
        self.app.action(self.body())
        self.host.yushang_at += timedelta(minutes=11)
        self.assertTrue(self.item()['retryable'])
        self.assertEqual(self.item()['retry_history'][0]['status'], 'interrupted')
        self.app.action(self.body())
        self.assertEqual(self.sql("SELECT COUNT(*) FROM yushang_briefing_retries WHERE status='running'"), [(1,)])

    def test_yushang_failure_writing_proof_rolls_back_everything(self):
        self.sql("CREATE TRIGGER reject_proof BEFORE INSERT ON yushang_briefing_inputs BEGIN SELECT RAISE(ABORT,'test'); END")
        yushang_proof = self.sql('SELECT * FROM yushang_briefing_inputs')
        self.app.action(self.body())
        self.assertEqual(self.first, self.public())
        self.assertEqual(self.sql('SELECT * FROM yushang_briefing_inputs'), yushang_proof)
        self.assertEqual(self.requests.call_count, 1)
        self.assertTrue(self.item()['retry_running'])

    def test_yushang_supplement_is_optional_exact_and_scoped(self):
        yushang_when = '2026-12-15T09:35:56.159761+00:00'
        self.sql('CREATE TABLE yushang_close_archive(trade_date TEXT,revision INTEGER,observed_at TEXT,payload TEXT)')
        self.sql('INSERT INTO yushang_close_archive VALUES(?,?,?,?)', '2026-12-15', 2, yushang_when, '{}')
        self.assertIsNone(self.item()['supplement_at'])
        with patch('yushang_close._yushang_archive', return_value=(2,dict(collected_at=yushang_when),False)):
            yushang_req = self.body()
            yushang_req['supplement'] = self.item()['supplement_at']
            self.assertTrue(yushang_req['supplement'])
            self.tools.run.return_value = [dict(id='M01',source='样本',label='市场宽度',as_of='2026-12-15T07:00:00Z',
                body=dict(trade_date='2026-12-15',basis='post_close',scope='沪深',adv=1,dec=1,flat=1,total=3))]
            yushang_data = dict(final=dict(yushang_tests._YUSHANG_DEEP_FINAL['final'],structure=[dict(text='仅凭市场参与面尚难验证需求。',refs=['M01'])]))
            self.requests.side_effect=lambda *args:self.host._yushang_deep_reply(*args, yushang_data)
            self.app.action(yushang_req)
            self.assertIn('新闻截止：2026-12-15 16:10:00', self.public()['text'])
            self.assertIn('17:35:56', self.public()['text'])
            self.assertNotIn('不在本期', str(self.requests.call_args))
            self.tools.run.assert_called_once_with('market_close', {})
            self.assertEqual(self.tools.initial.call_count, 1)  # first generation only; replay never calls live feeds


@unittest.skipUnless(__import__('os').name == 'posix', 'local owner grant requires a private POSIX directory')
class YushangRevisionTests(unittest.TestCase):
    def setUp(self):
        import os
        import hashlib
        from contextlib import closing
        import yushang_briefing as yushang_b
        self.host = yushang_tests.YushangBriefingTest()
        self.addCleanup(self.host.doCleanups)
        self.host.setUp()
        self.host._yushang_set_time(16, 0, 15)
        self.host._yushang_bind(self.host._yushang_model())
        self.host._yushang_news(yushang_at='2026-12-15T07:40:00Z')
        self.host._yushang_deep()
        self.app = self.host.yushang_app
        self.sql = self.host._yushang_sql
        self.transport = self.host.yushang_transport
        self.transport.side_effect = self.host._yushang_deep_reply
        self.host._yushang_save(postmarket={'enabled': True})
        yushang_start = self.host.yushang_at
        self.host._yushang_set_time(16, 10, 15)
        self.app._yushang_tick(self.host.yushang_at, yushang_start)
        self.original = self.sql('SELECT * FROM yushang_briefings')[0]
        self.proof = self.sql('SELECT * FROM yushang_briefing_inputs')[0]
        self.assertEqual(self.original[2], 'success')
        self.transport.reset_mock()
        self.day = '2026-12-15'
        self.challenge = 'a'*64
        yushang_path = self.host.yushang_db
        self.grant = yushang_path.with_name('.fixture.sqlite3.revise-2026-12-15-postmarket.json')
        with closing(yushang_b._yushang_db(yushang_path, yushang_readonly=True)) as yushang_db:
            yushang_row = yushang_db.execute('SELECT * FROM yushang_briefings').fetchone()
            yushang_scope = self.app._yushang_revision_scope(yushang_db,yushang_row)[0]
        self.doc = dict(action='revise', date=self.day, type='postmarket', scope=yushang_scope,
            db=[yushang_path.stat().st_dev, yushang_path.stat().st_ino], pid=os.getpid(),
            issued=int(self.host.yushang_at.timestamp()), challenge_sha256=hashlib.sha256(self.challenge.encode()).hexdigest(), supplement=None)
        self.grant.write_text(json.dumps(self.doc))
        self.grant.chmod(0o600)

    def body(self):
        return dict(action='revise',date=self.day,type='postmarket',confirm=True,supplement=None,
                    **self.app.yushang_revision_token(self.day,self.challenge))

    def test_yushang_private_scope_only(self):
        from types import SimpleNamespace
        from yushang_admin import yushang_admin_api
        yushang_admin=SimpleNamespace(briefing=self.app,csrf='personal',server=SimpleNamespace(yushang_merchant=None))
        yushang_args=dict(method='GET',path='/admin/api/briefing',query='revision=postmarket&date='+self.day,
                          nonce='',body=None,yushang_challenge=self.challenge)
        self.assertEqual(yushang_admin_api(yushang_admin,**yushang_args),(200,{'retry_token':self.body()['retry_token']}))
        self.assertEqual(yushang_admin_api(yushang_admin,yushang_authority=SimpleNamespace(csrf='child'),**yushang_args)[0],403)
        self.assertEqual(yushang_admin_api(yushang_admin,method='POST',path='/admin/api/briefing',query='',nonce='child',
            body=self.body(),yushang_authority=SimpleNamespace(csrf='child'))[0],403)
        self.assertFalse(self.app.state()['items'][0]['retryable'])
        self.assertFalse(self.app.state()['items'][0]['retry_token'])
        for yushang_change in (dict(confirm=1),dict(type='premarket'),dict(date='2026-12-14'),dict(supplement='x'),
                               dict(action='regenerate'),dict(retry_token='0'*64)):
            with self.assertRaises(ValueError): self.app.action(dict(self.body(),**yushang_change))
        self.transport.assert_not_called()

    def test_yushang_exact_claim_once_and_original_history(self):
        yushang_body=self.body()
        yushang_jobs=[]
        self.app._yushang_dispatch=yushang_jobs.append
        def yushang_try(_):
            try:return self.app.action(yushang_body)['queued']
            except ValueError:return False
        with ThreadPoolExecutor(5) as yushang_pool:
            self.assertEqual(sum(yushang_pool.map(yushang_try,range(5))),1)
        self.assertEqual(self.sql('SELECT * FROM yushang_briefings'),[self.original])
        self.app._yushang_run(*yushang_jobs[0])
        self.assertEqual(self.sql('SELECT trigger,yushang_attempt FROM yushang_briefings'),[('regenerate',2)])
        self.assertEqual(self.sql('SELECT status FROM yushang_briefing_retries ORDER BY yushang_attempt'),[('success',),('success',)])
        yushang_old=json.loads(self.sql('SELECT previous FROM yushang_briefing_retries WHERE yushang_attempt=1')[0][0])
        self.assertEqual([tuple(v.values()) for v in yushang_old],[self.original,self.proof])
        with self.assertRaises(ValueError): self.app.action(yushang_body)
        self.assertEqual(self.transport.call_count,1)

    def test_yushang_refuse_expired_changed_and_forged(self):
        yushang_body=self.body()
        with self.assertRaises(ValueError): self.app.yushang_revision_token(self.day,'b'*64)
        self.grant.chmod(0o644)
        with self.assertRaises(ValueError): self.app.action(yushang_body)
        self.grant.chmod(0o600)
        for yushang_change in (dict(pid=0),dict(db=[1,1]),dict(issued=self.doc['issued']-90),dict(scope='0'*64)):
            self.grant.write_text(json.dumps(dict(self.doc,**yushang_change)))
            with self.assertRaises(ValueError): self.app.action(yushang_body)
        self.grant.write_text(json.dumps(self.doc))
        self.host._yushang_news('extra','2026-12-15T08:00:01Z',yushang_title='新增消息', yushang_url='https://example.com/other')
        with self.assertRaises(ValueError): self.app.action(yushang_body)
        self.host._yushang_save(postmarket={'prompt':'变化'})
        with self.assertRaises(ValueError): self.app.action(yushang_body)
        self.transport.assert_not_called()

    def test_yushang_no_repeat_after_failed_attempt(self):
        yushang_body=self.body()
        self.transport.side_effect=lambda *args:self.host._yushang_reply(*args,' \t\n ')
        self.app.action(yushang_body)
        self.assertEqual(self.sql('SELECT * FROM yushang_briefings'),[self.original])
        self.assertEqual(self.sql('SELECT * FROM yushang_briefing_inputs'),[self.proof])
        self.assertEqual(self.sql('SELECT status FROM yushang_briefing_retries ORDER BY yushang_attempt'),[('success',),('failed',)])
        with self.assertRaises(ValueError): self.app.action(yushang_body)
        with self.assertRaises(ValueError): self.body()
        self.assertEqual(self.transport.call_count,1)

    def test_yushang_separate_operator_grant_after_failed_revision(self):
        import hashlib
        from contextlib import closing
        import yushang_briefing as yushang_b
        yushang_old = self.body()
        self.transport.side_effect = lambda *args: self.host._yushang_reply(*args, '')
        self.app.action(yushang_old)
        with closing(yushang_b._yushang_db(self.host.yushang_db, yushang_readonly=True)) as yushang_db:
            yushang_history = [dict(v) for v in yushang_db.execute('SELECT * FROM yushang_briefing_retries ORDER BY yushang_attempt')]
        self.assertEqual([v['status'] for v in yushang_history], ['success', 'failed'])
        yushang_grant = self.grant.with_name('.fixture.sqlite3.revise-2026-12-15-postmarket-attempt-3.json')
        self.challenge = 'c' * 64
        yushang_doc = dict(self.doc, attempt=3, challenge_sha256=hashlib.sha256(self.challenge.encode()).hexdigest(),
                           history_sha256=hashlib.sha256(yushang_b._yushang_json(yushang_history).encode()).hexdigest())
        yushang_grant.write_text(json.dumps(dict(yushang_doc, history_sha256='0'*64)))
        yushang_grant.chmod(0o600)
        with self.assertRaises(ValueError): self.body()
        yushang_grant.write_text(json.dumps(yushang_doc))
        with self.assertRaises(ValueError): self.app.action(yushang_old)
        with self.assertRaises(ValueError): self.app.yushang_revision_token(self.day, 'a'*64)
        yushang_new = self.body()
        self.transport.side_effect = lambda *args: self.host._yushang_reply(*args, '当日上证指数上涨0.10%。')
        self.assertTrue(self.app.action(yushang_new)['queued'])
        self.assertEqual(self.sql('SELECT yushang_attempt, trigger FROM yushang_briefings'), [(3,'regenerate')])
        self.assertTrue(self.sql('SELECT text FROM yushang_briefings')[0][0].endswith('当日上证指数上涨0.10%。'))
        self.assertEqual(self.sql('SELECT * FROM yushang_briefing_retries WHERE yushang_attempt<3 ORDER BY yushang_attempt'),
                         [tuple(v.values()) for v in yushang_history])
        with self.assertRaises(ValueError): self.app.action(yushang_new)
        self.assertEqual(self.transport.call_count,2)

    def test_yushang_no_publish_if_inputs_change_during_request(self):
        def yushang_change(*args):
            self.sql("UPDATE yushang_briefing_inputs SET yushang_digest='changed'")
            return self.host._yushang_deep_reply(*args)
        self.transport.side_effect=yushang_change
        self.app.action(self.body())
        self.assertEqual(self.sql('SELECT * FROM yushang_briefings'),[self.original])
        self.assertEqual(self.sql('SELECT status FROM yushang_briefing_retries WHERE yushang_attempt=2'),[('failed',)])
        self.assertEqual(self.transport.call_count,1)


if __name__ == '__main__': unittest.main()

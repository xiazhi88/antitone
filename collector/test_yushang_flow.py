"""Continuous annotation: isolated databases, deterministic clock, no external requests."""
import json
import sqlite3
import tempfile
import threading
import time
import unittest
from collections import Counter
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import yushang_ai as ai
from yushang_collector import yushang_init_db, yushang_news, yushang_apply_ai


class YushangFlowTests(unittest.TestCase):
    def setUp(self):
        yushang_tmp = tempfile.TemporaryDirectory()
        self.addCleanup(yushang_tmp.cleanup)
        self.db = Path(yushang_tmp.name) / 'flow.db'
        yushang_init_db(self.db)
        self.now = datetime(2026, 12, 12, tzinfo=timezone.utc)
        self.records = []
        self.delivered = []
        self.status = 200
        for yushang_name, yushang_handler in (('_yushang_now', lambda: self.now), ('_yushang_request', self.respond)):
            yushang_mock = patch.object(ai, yushang_name, side_effect=yushang_handler)
            yushang_mock.start()
            self.addCleanup(yushang_mock.stop)
        self.start()
        self.addCleanup(self.stop)

    def start(self):
        self.halt = threading.Event()
        self.app = ai.YushangAI(self.db, self.halt, lambda item, _: self.delivered.append(item))

    def stop(self):
        self.halt.set()
        if self.app._yushang_thread:
            self.app._yushang_thread.join(5)
            self.assertFalse(self.app._yushang_thread.is_alive())

    def sql(self, query, *args):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            return conn.execute(query, args).fetchall()

    def add(self, *names):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.executemany('''INSERT INTO yushang_news(yushang_id,yushang_title,yushang_published_at,
                yushang_source_name,yushang_source_url,yushang_summary) VALUES(?,?,'2026-12-12T00:00:00Z','测试',?,'摘要')''',
                [(name, name, 'https://example.invalid/'+name) for name in names])

    def action(self, action, **fields):
        return self.app.action(dict(action=action, **fields))

    def bind(self, task='annotation', name='model-a', key='fixture-only-token'):
        model_id = self.action('model.save', name=name, model=name, base_url='http://127.0.0.1:1/v1', api_key=key)['id']
        self.action('binding', task=task, model_ids=[model_id], strategy='single')
        return model_id

    def respond(self, endpoint, body):
        name = json.loads(body['messages'][1]['content'])['news']['title']
        self.records.append((endpoint.yushang_model, name))
        if self.status != 200:
            raise ValueError(f'模型请求失败（HTTP {self.status}）。')
        item = dict(id=1, title_zh=name, summary='标注：'+name, importance=4, sentiment=0.1, sentiment_strength=1,
                    region='CN', content_type='report', certainty='confirmed', story_title=name, story_digest=name,
                    keywords='测试,隔离,标注', taxonomy_codes=['topic.energy','sector.energy'], spillover_chain=[])
        fn = dict(name='process_news', arguments=json.dumps(dict(items=[item])))
        return dict(choices=[dict(message=dict(tool_calls=[dict(function=fn)]))])

    def until(self, condition, timeout=8):
        end = time.monotonic()+timeout
        while not condition():
            if time.monotonic() >= end:
                self.fail((self.app.state()['coverage'], self.records[-3:]))
            time.sleep(.025)

    def test_bootstrap_multiple_pages_foreground_priority_and_restart(self):
        self.add(*(f'old-{i}' for i in range(270)))
        yushang_init_db(self.db)
        self.stop(); self.start()
        self.add(*(f'fresh-{i}' for i in range(19)))
        self.app.start()
        self.until(lambda: self.app.state()['pending']==289)
        self.assertEqual(self.records, [])
        self.assertEqual(self.app.state()['coverage']['backfill_pending'], 270)
        self.action('settings', global_limit=1)
        self.bind()
        self.until(lambda: len(self.delivered)==289, 28)
        self.assertTrue(self.records[0][1].startswith('fresh-'))
        self.assertTrue(any(name.startswith('old-') for _,name in self.records[:8]))
        self.assertEqual(Counter(self.delivered),Counter(name for _,name in self.records))
        self.assertEqual(len(set(self.delivered)),289)
        self.assertEqual(self.app.state()['today_calls'],289)
        self.assertEqual(self.app.state()['coverage']['missing'],0)
        old = yushang_news(self.db,'q=old-25&limit=1')['items'][0]
        self.assertEqual(old['ai_annotation']['taxonomy_codes'], ['topic.energy','sector.energy'])
        self.assertEqual(old['summary'],'摘要')
        self.assertEqual(old['ai_summary'],'标注：'+old['title'])
        self.stop();self.start();self.bind();self.add('fresh-restart');self.app.start()
        self.until(lambda: len(self.delivered)==290)
        self.assertEqual(self.records[-1][1],'fresh-restart')
        self.assertEqual(self.app.state()['pending'],0)

    def test_pause_resume_missing_and_explicit_backfill_binding(self):
        self.action('settings', enabled=False)
        self.add('gap')
        self.bind()
        backup = self.bind('backfill', 'backup', '')
        self.action('settings', enabled=True)
        self.add('new');self.app.start()
        self.until(lambda: self.delivered==['new'])
        self.assertEqual(self.app.state()['coverage']['backfill_pending'],1)
        self.action('settings',auto_backfill=False)
        self.action('model.save',id=backup,api_key='fixture-only-backup')
        self.add('other');self.until(lambda:len(self.delivered)==2)
        self.assertEqual(self.delivered,['new','other'])
        self.action('settings',auto_backfill=True)
        self.until(lambda:len(self.delivered)==3)
        self.assertEqual(self.records[-1],('backup','gap'))

    def test_repair_missing_result_skip_canceled_finished_and_interrupted(self):
        self.add('canceled','in-flight','lost-result','valid','old-503')
        self.action('queue',id='canceled');self.action('cancel')
        for id,status,error in [('in-flight','running',None), ('lost-result','done',None),
                                ('old-503','failed','模型请求失败（HTTP 503）。')]:
            self.sql('INSERT INTO yushang_ai_jobs(yushang_news_id,yushang_status,yushang_manual,yushang_version,yushang_at,yushang_error) VALUES(?,?,0,1,?,?)',id,status,'2026-01-01',error)
        self.sql("INSERT INTO yushang_ai_results VALUES('valid','{}',1,'2026-01-01')")
        self.stop();self.start();self.bind();self.app.start()
        self.until(lambda:len(self.delivered)==2)
        self.assertEqual(set(self.delivered),{'lost-result','old-503'})
        self.assertEqual(self.app.state()['coverage']['missing'],2)
        self.assertEqual(self.app.state()['failed'],1)
        self.assertEqual(self.action('backfill',limit=10000)['queued'],1)
        self.until(lambda:len(self.delivered)==3)
        self.assertEqual(self.delivered[-1],'canceled')

    def test_retry_preserves_budget_across_restart_and_reaches_terminal_state(self):
        self.status=429
        self.action('settings',daily_limit=1)
        slot=self.bind();self.add('limited');self.app.start()
        self.until(lambda: self.app.state()['coverage']['retrying']==1)
        self.stop();self.start();self.action('model.save',id=slot,api_key='fixture-only-token')
        self.now+=timedelta(seconds=31);self.app.start()
        self.assertIsNone(self.app._yushang_claim())
        self.assertEqual(self.app.state()['today_calls'],1)
        self.action('settings',daily_limit=0)
        for count,delay in [(2,120),(3,600)]:
            # Finish both the persisted retry and the model's cooldown before
            # advancing the fake clock. The queue row is committed just before release.
            self.until(lambda: self.app.state()['coverage']['retrying']==1 and len(self.records)==count
                       and all(m['active']==0 for m in self.app.state()['models']))
            self.now+=timedelta(seconds=delay)
        self.until(lambda: self.app.state()['failed']==1)
        self.assertEqual(self.app.state()['today_calls'],4)
        self.stop();self.start();self.action('model.save',id=slot,api_key='fixture-only-token')
        self.assertIsNone(self.app._yushang_claim())
        self.assertEqual(self.app.state()['coverage']['retrying'],0)

    def test_temporary_failure_then_recovery_without_duplicate(self):
        self.status=503;self.bind();self.add('temporary');self.app.start()
        self.until(lambda: self.app.state()['coverage']['retrying']==1)
        self.until(lambda: all(m['active']==0 for m in self.app.state()['models']))
        self.status=200;self.now+=timedelta(seconds=31)
        self.until(lambda: self.delivered==['temporary'])
        self.assertEqual(self.app.state()['today_calls'],2)
        self.assertEqual(self.app.state()['coverage']['missing'],0)

    def test_source_anchor_survives_overlapping_ai_suggestions(self):
        meta = {'tickers':['000001'], 'sectors':['金融']}
        yushang_apply_ai(meta, {'tickers':['000001','600519'], 'sectors':['金融','消费']})
        self.assertEqual(meta['source_tickers'],['000001'])
        self.assertEqual(meta['source_sectors'],['金融'])
        self.assertEqual(meta['tickers'],['000001','600519'])
        self.assertEqual(meta['ai_sectors'],['金融','消费'])

    def test_explicit_repair_failed_only_on_opt_in_and_never_resend_committed(self):
        self.add('interrupted','complete')
        for name in ('interrupted','complete'):
            self.sql("INSERT INTO yushang_ai_jobs(yushang_news_id,yushang_status,yushang_manual,yushang_version,yushang_at) VALUES(?,'failed',0,1,'2026-01-01')",name)
        self.sql("INSERT INTO yushang_ai_results VALUES('complete','{}',1,'2026-01-01')")
        self.assertEqual(self.action('backfill',limit=100)['queued'],0)
        with self.assertRaises(ValueError):
            self.action('backfill',limit=100,include_failed='yes')
        self.assertEqual(self.action('backfill',limit=100,include_failed=True)['queued'],1)
        self.assertEqual(self.action('backfill',limit=100,include_failed=True)['queued'],0)
        self.bind();self.app.start();self.until(lambda: self.delivered==['interrupted'])
        self.assertEqual(self.app.state()['coverage']['missing'],0)

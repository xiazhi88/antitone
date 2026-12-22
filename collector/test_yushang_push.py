"""Isolated outbox tests. No real credentials, model runs, calendar downloads or messages."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch, Mock
import json
import os
import tempfile
import threading
import unittest

import yushang_collector as hub
import yushang_push as push
from yushang_briefing import YushangBriefing
from yushang_rss import YushangRawItem

_URL='https://example.org/antitone/webhook/isolated-example'


class YushangPushTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup)
        self.db=Path(tmp.name)/'qa.db';hub.yushang_init_db(self.db)
        self.now=datetime(2026,12,14,8,0,tzinfo=timezone(timedelta(hours=8))).timestamp()
        self.halt=threading.Event();self.addCleanup(self.halt.set)
        YushangBriefing(self.db,Mock(),self.halt)
        self.fake=Mock(return_value=('sent','平台已接收'))
        for m in [patch.dict(os.environ,{'ANTITONE_PUSH_WEBHOOK':''}),patch.object(push,'yushang_deliver',self.fake),
                  patch.object(push.time,'time',side_effect=lambda:self.now),patch.object(push.vault,'yushang_backend',return_value='memory')]:
            m.start();self.addCleanup(m.stop)
        self.restart()
    def restart(self):self.app=push.YushangPush(self.db,hub,self.halt)
    def sql(self,query,*params):
        with closing(self.app._db()) as conn,conn:return conn.execute(query,params).fetchall()
    def action(self,name,**fields):return self.app.action(dict(action=name,revision=self.app.cfg['revision'],confirm=True,**fields))
    def save(self,**fields):return self.action('save',**dict(dict(enabled=True,platform='custom',kinds=['premarket','postmarket','alert','sentiment','ops'],start='00:00',end='00:00',url=_URL,clear=False,remember=False),**fields))
    def rows(self):return self.app.state()['items']
    def brief(self,kind='premarket',offset=0):
        at=push._yushang_iso(self.now+offset)
        self.sql('INSERT INTO yushang_briefings(date,type,text,status,requested_at,cutoff_at,generated_at,trigger) VALUES(?,?,?,?,?,?,?,?)','2026-12-14',kind,'测试简报 [来源1](news:rss-'+'a'*64+')','success',at,at,at,'auto')
    def test_disabled_confirm_and_test(self):
        self.brief(offset=-50);self.app._tick(self.now);self.fake.assert_not_called();self.assertFalse(self.app.cfg['enabled'])
        for payload in [dict(action='test',revision=0),dict(action='save',confirm=True,revision=99)]:
            with self.assertRaises(ValueError):self.app.action(payload)
        for fields in [dict(start='25:16'),dict(url='http://127.0.0.1/'),dict(platform='no'),dict(kinds=['not-valid']),dict(url='')]:
            with self.assertRaises(ValueError):self.save(**fields)
        self.save(enabled=False);self.action('test');self.app._tick(self.now);self.assertEqual(self.rows()[0]['kind'],'test')
        self.assertEqual(self.fake.call_count,1);self.assertNotIn(_URL,json.dumps(self.app.state()));self.assertNotIn(_URL.encode(),self.db.read_bytes())
        with self.assertRaises(ValueError):self.action('test')
        self.restart();self.assertFalse(self.app.state()['settings']['has_url'])
    def test_only_new_reports_and_dedup_after_restart(self):
        os.environ['ANTITONE_PUSH_WEBHOOK']=_URL;self.restart();self.save(url='')
        self.brief(offset=-60);self.brief('midday');self.brief('postmarket');self.app._tick(self.now)
        self.assertEqual(self.fake.call_count,1);self.assertNotIn('news:',self.fake.call_args.args[4]);self.assertEqual(self.fake.call_args.args[2],'postmarket')
        self.assertIsNone(self.sql('SELECT body FROM yushang_push_log')[0][0]);self.restart();self.app._tick(self.now+15);self.assertEqual(self.fake.call_count,1)
        os.environ['ANTITONE_PUSH_WEBHOOK']=_URL+'/changed';self.restart();self.assertFalse(self.app.cfg['enabled']);self.assertFalse(self.app.url)
    def test_yushang_recreated_publication_is_silent_even_after_restart(self):
        os.environ['ANTITONE_PUSH_WEBHOOK']=_URL;self.restart();self.save(url='')
        self.brief('postmarket');self.sql("UPDATE yushang_briefings SET trigger='regenerate'")
        self.app._tick(self.now);self.restart();self.app._tick(self.now+30)
        self.assertEqual(self.rows(),[]);self.fake.assert_not_called()
    def test_yushang_early_editions_and_recovery_never_double_notify(self):
        self.save();self.brief('premarket');self.brief('postmarket')
        self.sql("UPDATE yushang_briefings SET status='running',text='基础版'")
        self.app._tick(self.now);self.fake.assert_not_called()
        self.sql("UPDATE yushang_briefings SET status='success',trigger='recovered' WHERE type='premarket'")
        self.sql("UPDATE yushang_briefings SET status='success',text='深度版' WHERE type='postmarket'")
        self.now+=15;self.app._tick(self.now)
        self.now+=20;self.app._tick(self.now)
        self.assertEqual(self.fake.call_count,1);self.assertEqual(self.fake.call_args.args[2],'postmarket')
    def test_changed_target_cancels_queued(self):
        self.save();self.brief();self.app._scan(self.now,True);self.save(url=_URL+'/other');self.app._tick(self.now)
        self.fake.assert_not_called();self.assertEqual(self.rows()[0]['status'],'skipped');self.assertFalse(self.rows()[0]['can_retry'])
    def test_rate_retry_id_and_limit(self):
        self.fake.return_value=('retry','限流');self.save();self.brief();self.app._tick(self.now)
        self.assertEqual(self.rows()[0]['status'],'retry');self.now+=28;self.app._tick(self.now);self.assertEqual(self.fake.call_count,1)
        for delta in (3,121,200):self.now+=delta;self.app._tick(self.now)
        self.assertEqual(self.fake.call_count,3);self.assertEqual(len({call.args[-1] for call in self.fake.call_args_list}),1)
        self.assertEqual(self.rows()[0]['status'],'failed');self.fake.return_value=('sent','ok');self.action('retry',id=self.rows()[0]['id']);self.app._tick(self.now)
        self.assertEqual(self.rows()[0]['status'],'sent');self.assertFalse(self.rows()[0]['can_retry'])
    def test_unknown_and_interruption_do_not_resend(self):
        os.environ['ANTITONE_PUSH_WEBHOOK']=_URL;self.restart();self.save(url='');self.brief();self.fake.side_effect=TimeoutError(_URL)
        self.app._tick(self.now);self.assertEqual(self.rows()[0]['status'],'unknown');self.assertNotIn(_URL,str(self.rows()));self.sql("UPDATE yushang_push_log SET status='sending'")
        self.restart();self.now+=900;self.app._tick(self.now);self.assertEqual(self.fake.call_count,1);self.assertEqual(self.rows()[0]['status'],'unknown')
    def test_hours_and_category(self):
        self.save(start='22:00',end='08:00');self.brief();self.app._tick(self.now);self.assertEqual(self.rows()[0]['status'],'skipped')
        self.now+=14*3600;self.brief('postmarket');self.app._tick(self.now);self.assertEqual(self.fake.call_count,1)
    def test_vault_failure_and_restore(self):
        values={}
        with patch.object(push.vault,'yushang_backend',return_value='macos'),patch.object(push.vault,'yushang_store',side_effect=values.__setitem__),patch.object(push.vault,'yushang_load',side_effect=values.get),patch.object(push.vault,'yushang_forget',side_effect=values.pop):
            self.save(remember=True);self.restart();self.assertTrue(self.app.cfg['enabled']);self.assertEqual(self.app.storage,'saved');self.assertNotIn(_URL.encode(),self.db.read_bytes())
            with patch.object(push.vault,'yushang_store',side_effect=push.vault.YushangVaultError()):
                with self.assertRaises(ValueError):self.save(url=_URL+'/new',remember=True)
            self.assertEqual(self.app.url,_URL);self.save(url='',clear=True,enabled=False);self.assertFalse(values);self.restart();self.assertFalse(self.app.url)
    def test_calendar_and_ops(self):
        self.save(kinds=['calendar','ops']);self.now+=5
        for i in range(3):self.sql("INSERT INTO yushang_source_runs(source_key,source_name,at,status) VALUES('test','示例',?,'error')",push._yushang_iso(self.now-3+i))
        for i in range(3):self.sql("INSERT INTO yushang_ai_logs(at,task,model,protocol,status,count) VALUES(?,'annotation','a','b','failed',1)",push._yushang_iso(self.now-3+i))
        event=dict(title='数据公布',importance=5,status='scheduled',scheduled_at=push._yushang_iso(self.now+100))
        with patch('yushang_calendar.yushang_calendar_request',return_value={'items':[event,dict(event,status='released'),dict(event,id='local:private')]}):
            for i in range(6):self.app._tick(self.now);self.now+=2
        self.assertEqual([r['kind'] for r in self.rows()].count('calendar'),1);self.assertEqual(sum(r['kind']=='ops' for r in self.rows()),2)
        self.assertEqual([r.args[4].count('数据公布') for r in self.fake.call_args_list if r.args[2]=='calendar'],[1])
    def test_late_annotation_and_sentiment(self):
        self.save(kinds=['alert','sentiment']);self.now+=10
        source=hub.YushangSource('CNBC Markets','https://www.cnbc.com/rss',None,'',60,source_key='qa')
        items=[YushangRawItem(f'https://www.cnbc.com/{i}',f'Company {i} reports earnings, revenue and profit', '',None,datetime.fromtimestamp(self.now-(60 if i!=5 else 620),timezone.utc)) for i in range(6)]
        hub._yushang_store(self.db,source,items);self.app._tick(self.now);self.fake.assert_not_called()
        result=dict(schema_version=3,region='US',taxonomy_codes=['topic.macro','sector.macro'],finance_relevance=0.97,importance=5,sentiment=0.9)
        for i,row in enumerate(self.sql('SELECT yushang_id FROM yushang_news ORDER BY yushang_seq')):
            self.sql('INSERT INTO yushang_ai_results(news_id,at,result,version) VALUES(?,?,?,1)',row[0],push._yushang_iso(self.now),json.dumps(dict(result,importance=5 if i in (0,5) else 3)))
        for dt in (11,65,20):self.now+=dt;self.app._tick(self.now)
        self.assertEqual(sorted(call.args[2] for call in self.fake.call_args_list),['alert','sentiment'])

    def test_local_admin_only_and_explicit_test(self):
        import urllib.request as u
        from urllib.error import HTTPError
        from yushang_admin import YushangAdmin
        import time as actual_time
        with hub.YushangServer(0,self.db,[],lan=False) as server:
            server.admin=YushangAdmin(server,hub,start_paused=True);base='http://127.0.0.1:'+str(server.server_port)
            threading.Thread(target=server.serve_forever,daemon=True).start()
            def call(action=None,csrf=True,expected=200):
                heads={'Content-Type':'application/json','Origin':base}
                if csrf:heads['X-Antitone-CSRF']=server.admin.csrf
                try:reply=u.build_opener(u.ProxyHandler({})).open(u.Request(base+'/admin/api/push',data=json.dumps(action).encode() if action else None,headers=heads),timeout=5)
                except HTTPError as exc:reply=exc
                with reply:
                    self.assertEqual(reply.status,expected);return json.load(reply)
            try:
                settings=call()['settings'];self.assertFalse(settings['enabled']);self.assertFalse(settings['has_url'])
                action=dict(action='save',enabled=False,platform='custom',kinds=['premarket'],url=_URL,start='08:00',end='21:00',remember=False,clear=False,confirm=True,revision=0)
                call(action,False,403);call(dict(action,confirm=False),True,400);call(action);self.fake.assert_not_called()
                self.assertNotIn(_URL,json.dumps(call()));call({'action':'test','confirm':True,'revision':1})
                for i in range(30):
                    if call()['items'][0]['status']=='sent':break
                    actual_time.sleep(.1)
                self.assertEqual(call()['items'][0]['status'],'sent');self.assertEqual(self.fake.call_count,1)
                self.assertNotIn(_URL,str(call()));self.assertNotIn(_URL.encode(),self.db.read_bytes())
            finally:server.yushang_stop.set();server.shutdown()

    def test_theme_gate(self):
        self.save(kinds=['theme']);self.now+=60
        def batch(n,value):return {j:(value,.9,self.now) for j in range(n)}
        def scan(n,m,value):
            with closing(self.app._db()) as c,c:
                self.app._themes(c,self.now,{'theme.ai_app':[batch(n,.6),batch(m,value)]})
        scan(2,3,-.8);scan(5,2,.4);self.assertFalse(self.rows())
        scan(3,2,-.8);self.now+=60;scan(6,2,.4);self.assertEqual(len(self.rows()),1)
        self.now+=7200;scan(6,2,.4);self.assertEqual(len(self.rows()),2)
        self.app._dispatch(self.now);self.assertEqual(self.fake.call_args.args[2],'theme')

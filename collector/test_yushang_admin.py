"""Loopback administration, real SQLite, and a synthetic local model. Never reaches the internet."""
import json
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from contextlib import closing
from datetime import datetime,timezone
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.request import Request,build_opener,ProxyHandler
from urllib.error import HTTPError
from unittest.mock import patch

import yushang_collector as hub
from yushang_access import yushang_key_action
from yushang_admin import YushangAdmin
from yushang_rss import YushangRawItem

class YushangControlTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup)
        self.db=Path(temp.name)/'隔离 数据.sqlite';hub.yushang_init_db(self.db)
        self.yushang_api_key=yushang_key_action(self.db,{'action':'create','name':'qa','scope':'write'})['api_key']
        self.server=hub.YushangServer(0,self.db,[])
        self.server.admin=YushangAdmin(self.server,hub)
        self.base='http://127.0.0.1:'+str(self.server.server_port)
        threading.Thread(target=self.server.serve_forever,daemon=True).start()
        self.addCleanup(self.server.server_close);self.addCleanup(self.server.shutdown);self.addCleanup(self.server.yushang_stop.set)
        self.token=self.req('state')['csrf']
    def req(self,path,body=None,expected=200,headers=None):
        url=self.base+(path if path.startswith('/') else '/admin/api/'+path)
        hdr={'Content-Type':'application/json'}
        if path.startswith('/v1/'):hdr['X-API-Key']=self.yushang_api_key
        elif body is not None:hdr.update({'Origin':self.base,'X-Antitone-CSRF':self.token})
        hdr.update(headers or {})
        try:r=build_opener(ProxyHandler({})).open(Request(url,data=None if body is None else json.dumps(body).encode(),headers=hdr),timeout=6)
        except HTTPError as e:r=e
        with r:
            raw=r.read();self.assertEqual(r.status,expected,raw[:220])
            if '/admin' in url:
                self.assertNotIn('Access-Control-Allow-Origin',r.headers);self.assertIn("frame-ancestors 'none'",r.headers['Content-Security-Policy'])
            return json.loads(raw) if 'application/json' in r.headers['Content-Type'] else raw.decode()
    def action(self,verb,**fields):
        return self.req('action',{'action':verb,'revision':self.req('state')['revision'],**fields})
    def test_yushang_api_manual(self):
        self.assertIn('href="/docs"',self.req('/admin'))
        yushang_doc=self.req('/docs')
        self.assertEqual(yushang_doc,self.req('/docs/'))
        self.assertIn(self.base+'/v1/news?limit=2',yushang_doc)
        self.assertNotIn(self.token,yushang_doc)
        self.req('/docs',expected=403,headers={'Host':'outside.invalid'})
        self.assertEqual(self.req('/v1/news?limit=2')['items'],[])
    def test_guard_and_port_identity(self):
        self.assertEqual(self.req('/healthz')['admin'],'/admin')
        self.assertIn('Antitone',self.req('/admin'))
        for target in ('yushang_admin.css','yushang_admin.js','yushang_ai_ui.js','yushang_ai_ui.css'):
            self.assertTrue(self.req('/admin/'+target))
        self.req('/admin/yushang_ai.py',expected=404)
        self.req('state',expected=403,headers={'Origin':'http://localhost:9876'})
        self.req('state',expected=403,headers={'Host':'nonlocal.invalid'})
        for hdr in ({'Origin':'null'},{'X-Antitone-CSRF':'wrong'},{'Sec-Fetch-Site':'cross-site'}):
            self.req('action',{'action':'pause','paused':True},403,hdr)
        self.assertFalse(self.req('state')['paused'])
    def test_paused_source_editor_revision_packs_and_backup(self):
        self.action('pause',paused=True);initial=self.req('state')
        self.assertTrue(all(not r['enabled'] for r in initial['sources']))
        self.action('source.save',name='本机测试',url='https://example.org/feed.xml',poll_seconds=120,category='财经',enabled=True)
        self.req('action',{'action':'pause','revision':initial['revision'],'paused':False},400)
        row=self.req('state')['sources'][0];self.assertEqual(row['category'],'财经')
        self.action('source.save',id=row['id'],enabled=False,poll_seconds=180)
        self.assertFalse(self.req('state')['sources'][0]['enabled'])
        self.assertEqual(self.req('export')['sources'][0]['category'],'财经')
        self.action('source.remove',id=row['id'])
        self.action('source.save',id='sina',enabled=True,poll_seconds=1800)
        self.assertTrue(next(r['enabled'] for r in self.req('state')['sources'] if r['id']=='sina'))
        self.req('action',{'action':'probe','url':'http://127.0.0.1:1'},400)
        pack=json.dumps({'schema':'antitone.sources/v1','name':'本机验收','id':'local.test','version':1,'sources':[{'name':'隔离源','url':'https://example.com/rss','category':'测试'}]})
        preview=self.action('pack.preview',pack=pack)['preview'];self.assertTrue(preview['can_apply'])
        self.action('pack.apply',pack=pack,preview_revision=preview['revision']);self.assertEqual(self.req('state')['packs'][0]['id'],'local.test')
        self.assertTrue(self.action('pack.preview',pack=pack)['preview']['unchanged'])
        self.assertFalse(self.server.admin.workers)
        name=self.action('backup')['name'];self.assertTrue((self.server.admin.root/name).is_file())
        with closing(sqlite3.connect(self.server.admin.root/name)) as conn:self.assertEqual(conn.execute('PRAGMA integrity_check').fetchone()[0],'ok')
    def test_yushang_ai_settings_keep_write_guard_when_removing_limits(self):
        yushang_initial = self.req('ai')
        self.assertIs(yushang_initial['enabled'], True)
        self.assertIs(yushang_initial['auto_backfill'], True)
        self.assertEqual(yushang_initial['coverage'],
                         dict(total=0, annotated=0, missing=0, backfill_pending=0, retrying=0))
        self.req('ai', dict(action='settings', enabled=False, auto_backfill=False, global_limit=1,
                            interval_seconds=5, daily_limit=1, max_tokens=800))
        yushang_guarded = self.req('ai')
        yushang_remove_limits = dict(action='settings', interval_seconds=0, daily_limit=0, max_tokens=0)
        for yushang_headers in ({'Origin': 'http://localhost:9876'}, {'X-Antitone-CSRF': ''},
                                {'X-Antitone-CSRF': 'wrong'}, {'Sec-Fetch-Site': 'cross-site'}):
            with self.subTest(headers=yushang_headers):
                self.req('ai', yushang_remove_limits, 403, yushang_headers)
                self.assertEqual(self.req('ai'), yushang_guarded)
        self.req('ai', dict(yushang_remove_limits, max_tokens=255), 400)
        self.assertEqual(self.req('ai'), yushang_guarded)
        self.req('ai', yushang_remove_limits)
        yushang_expected = {**yushang_guarded, 'interval_seconds': 0, 'daily_limit': 0, 'max_tokens': 0}
        self.assertEqual(self.req('ai'), yushang_expected)
        self.assertEqual(yushang_expected['today_calls'], 0)
        self.assertEqual(yushang_expected['logs'], [])

    def test_automatic_annotation_and_scored_alert(self):
        seen=[]
        class Fake(BaseHTTPRequestHandler):
            def do_POST(inner):
                seen.append(json.loads(inner.rfile.read(int(inner.headers['Content-Length']))))
                result={'summary':'测试用模型摘要','importance':5,'sentiment':0.7,'confidence':0.95,'tickers':['600519'],'sectors':['sector.consumer']}
                raw=json.dumps({'choices':[{'message':{'content':json.dumps(result)}}]}).encode()
                inner.send_response(200);inner.send_header('Content-Length',str(len(raw)));inner.end_headers();inner.wfile.write(raw)
            def log_message(inner,*a):pass
        model=ThreadingHTTPServer(('127.0.0.1',0),Fake);threading.Thread(target=model.serve_forever,daemon=True).start()
        self.addCleanup(model.server_close);self.addCleanup(model.shutdown)
        self.req('/v1/signals/rules',{'name':'高重要度测试','direction':'all','min_imp':4,'min_conf':0.9})
        config=self.req('ai');self.assertIs(config['enabled'],True);self.assertIs(config['auto_backfill'],True);self.assertFalse(config['has_key'])
        self.req('ai', dict(action='settings', enabled=False, auto_backfill=False, global_limit=1,
                            interval_seconds=5, daily_limit=1, max_tokens=800))
        prompt='隔离标记：{{title}}，仅从材料提取。{{summary}}'
        self.req('ai',{'action':'prompt','prompt':prompt,'version':config['version']})
        self.req('ai',{'action':'prompt','prompt':'冲突测试','version':config['version']},400)
        self.req('ai',{'action':'settings','base_url':'http://127.0.0.1:%s/v1'%model.server_port,'model':'test-model','api_key':'example-only-token','enabled':True,'interval_seconds':5,'daily_limit':1})
        source=hub.channel_sources(['cninfo'])[0];raw=YushangRawItem('https://static.cninfo.com.cn/finalpage/2026-12-12/12345678.PDF','隔离公告','原始摘要','600001',datetime.now(timezone.utc))
        with patch('yushang_china.yushang_collect_channel',return_value=[raw]):hub.yushang_collect(self.db,source)
        for i in range(100):
            if self.req('/v1/signals/rules/hits')['hits']:break
            time.sleep(.1)
        self.assertEqual(len(seen),1);self.assertIn('隔离标记',seen[0]['messages'][1]['content']);self.assertIn('隔离公告',seen[0]['messages'][1]['content'])
        items=self.req('/v1/news?ticker=600519')['items'];self.assertEqual(len(items),1);item=items[0]
        self.assertEqual(item['summary'],'原始摘要');self.assertEqual(item['ai_summary'],'测试用模型摘要');self.assertIn('600001',item['tickers'])
        self.assertEqual(self.req('/v1/news/'+item['id'])['importance'],5)
        self.assertEqual(self.req('/v1/stories/'+item['id'])['items'][0]['confidence'],.95)
        self.assertTrue(self.req('/v1/signals/rules/hits')['hits']);state=self.req('ai');self.assertEqual(state['done'],1);self.assertEqual(state['today_calls'],1)
        self.assertNotIn('example-only-token',json.dumps(state));self.assertNotIn(b'example-only-token',self.db.read_bytes())

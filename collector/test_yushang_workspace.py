"""One collector with distinct admin views and an isolated customer authority."""
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
from pathlib import Path
import socket
import sqlite3
import tempfile
import threading
import unittest

import yushang_collector as hub
from yushang_access import yushang_key_action
from yushang_admin import YushangAdmin
import yushang_manager as manager

YUSHANG_MODE = '/admin/api/merchant/workspace'
YUSHANG_PANEL = '/admin/api/merchant'
YUSHANG_CHILD = '/admin/merchant/api/'
YUSHANG_CUSTOMERS = YUSHANG_CHILD+'merchant'


class TestYushangWorkspace(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name).resolve()/'personal.sqlite3'
        hub.yushang_init_db(self.db)
        self.key = yushang_key_action(self.db,{'action':'create','name':'fixture','scope':'write'})['api_key']
        self.start()

    def start(self):
        server = hub.YushangServer(0,self.db,[],lan=False)
        self.addCleanup(server.server_close)
        self.addCleanup(server.yushang_stop.set)
        server.admin = YushangAdmin(server,hub,[],start_paused=True)
        self.server,self.admin_port = server,server.server_port
        threading.Thread(target=server.serve_forever,daemon=True).start()
        self.addCleanup(server.shutdown)
        self.csrf = server.admin.csrf

    def req(self,port,path,body=None,token=None,expected=200,extra=None):
        headers={'Content-Type':'application/json'}
        if token: headers.update({'X-Antitone-CSRF':token,'Origin':f'http://127.0.0.1:{port}'})
        headers.update(extra or {})
        with closing(http.client.HTTPConnection('127.0.0.1',port,timeout=18)) as conn:
            conn.request('GET' if body is None else 'POST',path,json.dumps(body) if body is not None else None,headers)
            with conn.getresponse() as reply:
                data=json.load(reply)
                self.assertEqual(reply.status,expected,str(data.get('error','status mismatch')))
                return data

    def switch(self,action='enter',expected=200):
        return self.req(self.admin_port,YUSHANG_MODE,dict(action=action,confirm=True),self.csrf,expected)

    def test_yushang_no_implicit_switch_or_user_paths(self):
        info = self.req(self.admin_port,YUSHANG_PANEL)
        self.assertFalse(info['enabled'] or info['workspace']['running'])
        self.req(self.admin_port,YUSHANG_MODE,expected=404)
        for h in [{'Origin':'null'},{'X-Antitone-CSRF':'wrong'},{'Sec-Fetch-Site':'cross-site'},
                  {'Authorization':'Bearer invalid'},{'X-API-Key':self.key},{'X-Forwarded-For':'127.0.0.1'}]:
            self.req(self.admin_port,YUSHANG_MODE,dict(action='enter',confirm=True),self.csrf,403,h)
        for b in [dict(action='enter'),dict(action='enter',confirm=1),dict(action='enter',confirm=True,db='other'),
                  dict(action='enter',confirm=True,admin_port=1234),dict(action='other',confirm=True)]:
            self.req(self.admin_port,YUSHANG_MODE,b,self.csrf,400)
        self.assertFalse((self.server.admin.root/'merchant-workspace').exists())

    def test_yushang_real_enter_issue_return_restart_and_disable(self):
        with ThreadPoolExecutor(max_workers=3) as pool:
            results=list(pool.map(lambda _:self.switch(),range(3)))
        self.assertEqual(results,[results[0]]*3)
        active=results[0];port=self.admin_port;gateway=active['gateway_port']
        self.assertTrue(active['running']);self.assertNotIn('admin_port',active);self.assertNotEqual(port,gateway)
        state=self.req(port,YUSHANG_CHILD+'state');self.assertTrue(state['paused'] and state['merchant_mode'])
        self.assertFalse(any(row['enabled'] or row['kind']!='channel' for row in state['sources']))
        merchant=self.req(self.admin_port,YUSHANG_CUSTOMERS);self.assertTrue(merchant['enabled']);self.assertFalse(merchant['automation'])
        self.assertEqual(state['address'],f'http://127.0.0.1:{self.admin_port}');self.assertNotEqual(merchant['csrf'],self.csrf)
        self.req(port,YUSHANG_CUSTOMERS+'/workspace',dict(action='enter',confirm=True),merchant['csrf'],404)
        self.req(port,YUSHANG_CHILD+'keys',expected=404)
        self.req(gateway,YUSHANG_MODE,expected=404)
        body=dict(action='open',event_id='new-1',customer_ref='local-test')
        self.req(self.admin_port,YUSHANG_CUSTOMERS,body,self.csrf,403)
        key=self.req(self.admin_port,YUSHANG_CUSTOMERS,body,merchant['csrf'])['api_key']
        self.assertTrue(key.startswith('atm_'))
        self.req(self.admin_port,'/v1/news',expected=401,extra={'X-API-Key':key})
        self.req(self.admin_port,'/v1/news',extra={'X-API-Key':self.key})
        lease=dict(action='open',client_id='2'*32,takeover=False)
        self.req(gateway,'/v1/session',lease,expected=401,extra={'X-API-Key':self.key})
        token=self.req(gateway,'/v1/session',lease,extra={'X-API-Key':key})['token']
        self.req(gateway,'/v1/news',extra={'Authorization':'Bearer '+token})
        self.switch('disable',409)
        self.req(gateway,'/v1/session',dict(lease,action='release'),extra={'Authorization':'Bearer '+token})
        self.assertFalse(self.req(self.admin_port,YUSHANG_PANEL)['enabled'])
        self.assertNotIn('customers',self.req(self.admin_port,YUSHANG_PANEL))
        with closing(sqlite3.connect(self.db)) as db:
            self.assertIsNone(db.execute("SELECT 1 FROM sqlite_master WHERE name LIKE 'yushang_merchant_%'").fetchone())
        self.server.yushang_stop.set();self.server.shutdown();self.server.server_close()
        self.start()
        self.assertEqual(self.req(self.admin_port,YUSHANG_PANEL)['workspace'],active)
        self.assertEqual(self.req(self.admin_port,YUSHANG_CUSTOMERS)['customers'][0]['customer_ref'],'local-test')
        self.assertNotIn('personal_port',self.req(self.admin_port,YUSHANG_CUSTOMERS))
        self.req(self.admin_port,YUSHANG_CUSTOMERS,body,merchant['csrf'],403)
        lease['client_id']='3'*32
        renewed=self.req(gateway,'/v1/session',lease,extra={'X-API-Key':key})
        self.req(gateway,'/v1/session',dict(lease,action='release'),extra={'Authorization':'Bearer '+renewed['token']})
        self.assertFalse(self.switch('disable')['running'])
        self.assertFalse(self.switch('disable')['running'])
        with socket.socket() as sock:
            sock.settimeout(1);self.assertNotEqual(sock.connect_ex(('127.0.0.1',gateway)),0)
        self.assertEqual(self.switch(),active)
        self.assertEqual(self.req(self.admin_port,YUSHANG_CUSTOMERS)['customers'][0]['customer_ref'],'local-test')
        self.switch('disable')
        self.req(self.admin_port,'/v1/news',extra={'X-API-Key':self.key})

    def test_yushang_legacy_management_port_is_unused(self):
        yushang_active = self.switch()
        yushang_csrf = self.req(self.admin_port,YUSHANG_CUSTOMERS)['csrf']
        yushang_key = self.req(self.admin_port,YUSHANG_CUSTOMERS,dict(action='open',customer_ref='old-01',event_id='old-1'),yushang_csrf)['api_key']
        self.switch('disable')
        with socket.socket() as yushang_sock:
            yushang_sock.bind(('127.0.0.1',0));yushang_sock.listen(1)
            yushang_record=dict(enabled=True,admin_port=yushang_sock.getsockname()[1],gateway_port=yushang_active['gateway_port'])
            yushang_path=self.server.admin.yushang_workspace.path
            manager._yushang_write(yushang_path,yushang_record)
            self.server.yushang_stop.set();self.server.shutdown();self.server.server_close()
            self.start()
            self.assertEqual(self.req(self.admin_port,YUSHANG_PANEL)['workspace'],yushang_active)
            self.assertEqual(self.req(self.admin_port,YUSHANG_CUSTOMERS)['customers'][0]['customer_ref'],'old-01')
            self.assertEqual(manager._yushang_read(yushang_path,None),yushang_record)
            self.req(yushang_active['gateway_port'],'/v1/session',dict(action='open',client_id='1'*32,takeover=False),extra={'X-API-Key':yushang_key})
            yushang_sock.setblocking(False)
            with self.assertRaises(BlockingIOError):yushang_sock.accept()

    def test_yushang_two_tabs_share_sources_without_crossing_credentials(self):
        yushang_port=self.admin_port
        self.req(yushang_port,YUSHANG_CHILD+'state',expected=404)
        yushang_gateway=self.switch()['gateway_port']
        yushang_merchant=self.req(yushang_port,YUSHANG_CHILD+'state')
        yushang_personal=self.req(yushang_port,'/admin/api/state')
        self.assertFalse(yushang_personal['merchant_mode'])
        yushang_action=dict(action='source.save',revision=yushang_merchant['revision'],name='商户测试',url='https://example.org/merchant.xml',poll_seconds=300,enabled=False)
        self.req(yushang_port,YUSHANG_CHILD+'action',yushang_action,self.csrf,403)
        self.req(yushang_port,'/admin/api/action',yushang_action,yushang_merchant['csrf'],403)
        self.req(yushang_port,YUSHANG_CHILD+'action',yushang_action,yushang_merchant['csrf'])
        for yushang_h in [{'Host':'localhost:1'},{'Origin':'null'},{'X-Forwarded-Host':'localhost'},
                          {'Sec-Fetch-Site':'cross-site'},{'X-API-Key':self.key},{'Authorization':'Bearer invalid'}]:
            self.req(yushang_port,YUSHANG_CHILD+'state',expected=403,extra=yushang_h)
        self.req(yushang_port,YUSHANG_CUSTOMERS+'/entitlements',expected=404)
        self.req(yushang_gateway,YUSHANG_CHILD+'state',expected=404)
        for yushang_prefix, yushang_nonce in [('/admin/api/',self.csrf),(YUSHANG_CHILD,yushang_merchant['csrf'])]:
            self.req(yushang_port,yushang_prefix+'subscription',expected=404)
            self.req(yushang_port,yushang_prefix+'subscription',dict(action='state'),yushang_nonce,404)
        for yushang_route in ('ai','push','updates','briefing','news','taxonomy'):
            self.req(yushang_port,YUSHANG_CHILD+yushang_route)
        def yushang_read(yushang_i):
            yushang_prefix=YUSHANG_CHILD if yushang_i%2 else '/admin/api/'
            yushang_result=self.req(yushang_port,yushang_prefix+'state')
            self.assertEqual(yushang_result['merchant_mode'],bool(yushang_i%2))
            self.assertTrue(yushang_result['shared_collection'])
            self.assertTrue(any(yushang_src['name']=='商户测试' and not yushang_src['customer_shared'] for yushang_src in yushang_result['sources']))
        with ThreadPoolExecutor(max_workers=4) as yushang_pool:
            list(yushang_pool.map(yushang_read,range(12)))
        self.switch('disable')
        self.req(yushang_port,YUSHANG_CHILD+'state',expected=404)
        self.req(yushang_port,YUSHANG_CHILD+'action',yushang_action,yushang_merchant['csrf'],404)
        self.assertFalse(self.req(yushang_port,YUSHANG_PANEL)['workspace']['running'])

    def test_yushang_one_collector_real_customer_scope(self):
        from datetime import datetime,timezone,timedelta
        from unittest.mock import patch
        from yushang_rss import YushangRawItem
        yushang_admin=self.server.admin
        yushang_port=self.admin_port
        def yushang_action(yushang_name,**yushang_data):
            return self.req(yushang_port,'/admin/api/action',dict(action=yushang_name,revision=yushang_admin._revision(),**yushang_data),self.csrf)
        for yushang_name in ('private','allowed'):
            yushang_action('source.save',name=yushang_name,url='https://example.org/'+yushang_name+'.xml',enabled=True)
        yushang_sources={r['name']:s for r,s in yushang_admin._entries()}
        yushang_source=yushang_sources['allowed'];yushang_id=yushang_source.source_key
        with patch('yushang_admin.YushangAdmin',side_effect=AssertionError('second collector started')):
            yushang_gateway=self.switch()['gateway_port']
        yushang_panel=self.req(yushang_port,YUSHANG_CUSTOMERS)
        self.assertEqual(yushang_panel['shared_count'],0)
        self.assertEqual(self.req(yushang_port,'/admin/api/state')['sources'],self.req(yushang_port,YUSHANG_CHILD+'state')['sources'])
        def yushang_manage(**yushang_data):
            return self.req(yushang_port,YUSHANG_CUSTOMERS,yushang_data,yushang_panel['csrf'])
        yushang_manage(action='save_plan',event_id='save',plan_id='write',name='测试',signals_write=True,takeover=True,seats=1,rpm=120,parallel=5)
        def yushang_login(yushang_name):
            yushang_key=yushang_manage(action='open',event_id='grant-'+yushang_name,customer_ref=yushang_name,plan_id='write')['api_key']
            yushang_lease=self.req(yushang_gateway,'/v1/session',dict(action='open',client_id='3'*32,takeover=False),extra={'X-API-Key':yushang_key})
            return {'Authorization':'Bearer '+yushang_lease['token']}
        yushang_first,yushang_second=map(yushang_login,('one','two'))
        def yushang_get(yushang_path,yushang_expected=200):return self.req(yushang_gateway,yushang_path,expected=yushang_expected,extra=yushang_first)
        with patch('yushang_close.yushang_close_request',return_value={'status':'pending'}) as yushang_archive:
            self.req(yushang_gateway,'/v1/market/close',expected=401)
            self.assertEqual(yushang_get('/v1/market/close?date=2026-12-15')['status'],'pending')
            yushang_archive.assert_called_once_with(self.db,'date=2026-12-15')
        yushang_rules='/v1/signals/rules';yushang_hits=yushang_rules+'/hits'
        for yushang_h,yushang_keyword in [(yushang_first,'电池'),(yushang_second,'无关测试')]:
            self.req(yushang_gateway,yushang_rules,dict(name='测试规则',min_imp=0,keywords=[yushang_keyword]),extra=yushang_h)
        self.req(yushang_port,yushang_rules,dict(name='个人规则',min_imp=0),extra={'X-API-Key':self.key})
        yushang_now=datetime.now(timezone.utc)-timedelta(minutes=1)
        def yushang_ingest(yushang_src,yushang_label):
            yushang_raw=YushangRawItem('https://example.org/'+yushang_label,'固态电池订单大幅增长，企业净利润同比上升',yushang_label,None,yushang_now)
            with patch.object(hub,'_yushang_fetch',return_value=(b'data','https://example.org/')),patch.object(hub,'yushang_parse_source',return_value=[yushang_raw]):
                self.assertEqual(hub._yushang_read_source(self.db,yushang_src,yushang_notify=yushang_admin.yushang_workspace.notify)['inserted'],1)
            return hub.yushang_news(self.db,'limit=1')['items'][0]['id']
        yushang_hidden=yushang_ingest(yushang_sources['private'],'private-article')
        self.assertEqual(yushang_get('/v1/news')['items'],[])
        self.assertEqual(yushang_get(yushang_hits)['hits'],[])
        yushang_old=yushang_admin._revision()
        yushang_body=dict(action='source.share',id=yushang_id,shared=True,revision=yushang_old,confirm=True)
        self.req(yushang_port,YUSHANG_CHILD+'action',dict(yushang_body,confirm=False),yushang_panel['csrf'],400)
        self.req(yushang_port,YUSHANG_CHILD+'action',yushang_body,yushang_panel['csrf'])
        self.req(yushang_port,YUSHANG_CHILD+'action',yushang_body,yushang_panel['csrf'],400)
        yushang_visible=yushang_ingest(yushang_source,'public-article')
        with closing(hub.yushang_db(self.db)) as yushang_db,yushang_db:
            for yushang_k in (yushang_visible,yushang_hidden):
                yushang_annotation=dict(schema_version=3,importance=4,finance_relevance=.9,content_type='report',summary='标注-'+yushang_k,taxonomy_codes=['topic.energy','sector.new_energy'],sectors=['新能源'],themes=[dict(code='theme.solid_battery',confidence=.9)],sentiment=.5,keywords=['固态电池'])
                yushang_db.execute('insert into yushang_ai_results values (?,?,1,?)',(yushang_k,json.dumps(yushang_annotation),hub._yushang_iso(yushang_now)))
        for yushang_k in (yushang_hidden,yushang_visible):yushang_admin._on_result(yushang_k,{})
        self.assertEqual(yushang_get('/v1/news')['items'][0]['ai_summary'],'标注-'+yushang_visible)
        self.assertEqual(len(self.req(yushang_port,'/v1/news',extra={'X-API-Key':self.key})['items']),2)
        self.assertTrue(self.req(yushang_port,yushang_hits,extra={'X-API-Key':self.key})['hits'])
        self.assertEqual(len(yushang_get(yushang_hits)['hits']),1)
        self.assertEqual(self.req(yushang_gateway,yushang_hits,extra=yushang_second)['hits'],[])
        for yushang_route in ('/v1/news','/v1/news/'+yushang_visible,'/v1/stories/'+yushang_visible,'/v1/sectors/overview','/v1/themes/overview',yushang_hits):
            yushang_data=json.dumps(yushang_get(yushang_route))
            self.assertNotIn(yushang_hidden,yushang_data);self.assertNotIn('private-article',yushang_data)
        self.assertEqual(yushang_get('/v1/stories/'+yushang_visible)['item_count'],1)
        for yushang_route in ('/v1/news/','/v1/stories/'):yushang_get(yushang_route+yushang_hidden,404)
        self.assertEqual(yushang_get('/v1/briefing/history')['items'],[])
        with closing(hub.yushang_db(yushang_admin.yushang_workspace.control.yushang_db_path,yushang_read_only=True)) as yushang_conn:
            for yushang_table in ('yushang_news','yushang_ai_jobs','yushang_ai_results','yushang_api_keys'):
                self.assertIsNone(yushang_conn.execute('SELECT 1 FROM '+yushang_table+' LIMIT 1').fetchone())
        yushang_action('source.share',id=yushang_id,shared=False,confirm=True)
        self.assertEqual(yushang_get(yushang_hits)['hits'],[]);self.assertEqual(yushang_get('/v1/news')['items'],[])
        yushang_get('/v1/news/'+yushang_visible,404);yushang_get('/v1/stories/'+yushang_visible,404)
        self.assertTrue(all(x['news_count']==0 for x in yushang_get('/v1/sectors/overview')['sectors']))
        self.assertEqual(self.req(yushang_port,YUSHANG_CUSTOMERS)['shared_count'],0)
        self.assertEqual(self.req(yushang_port,'/admin/api/ai')['today_calls'],0)

    def test_yushang_permission_persistence_and_reset(self):
        def yushang_act(yushang_kind,**yushang_args):
            return self.req(self.admin_port,'/admin/api/action',dict(action=yushang_kind,revision=self.server.admin._revision(),**yushang_args),self.csrf)
        yushang_act('source.save',name='示例',url='https://example.org/first',enabled=True)
        yushang_id=self.server.admin.state()['sources'][0]['id']
        yushang_act('source.share',id=yushang_id,shared=True,confirm=True)
        self.server.yushang_stop.set();self.server.shutdown();self.server.server_close();self.start()
        self.assertEqual(self.server.admin.yushang_shared_keys(),{yushang_id})
        yushang_act('source.save',id=yushang_id,enabled=False);yushang_act('source.save',id=yushang_id,enabled=True)
        self.assertFalse(self.server.admin.yushang_shared_keys())
        yushang_act('source.share',id=yushang_id,shared=True,confirm=True)
        yushang_act('source.save',id=yushang_id,url='https://example.org/changed',enabled=True)
        self.assertFalse(self.server.admin.yushang_shared_keys())
        yushang_act('source.save',id='sina',enabled=True)
        yushang_act('source.share',id='sina',shared=True,confirm=True)
        self.assertEqual(self.server.admin.yushang_shared_keys(),{'sina'})
        yushang_act('source.save',id='sina',enabled=False)
        self.assertFalse(self.server.admin.yushang_shared_keys())

    def test_yushang_occupied_original_port_does_not_redirect(self):
        prior=self.switch()
        self.switch('disable')
        with socket.socket() as sock:
            sock.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
            sock.bind(('127.0.0.1',prior['gateway_port']));sock.listen(1)
            self.assertEqual(self.switch(expected=409)['error'],'port_in_use')
            self.assertIsNone(self.req(self.admin_port,YUSHANG_PANEL)['workspace']['gateway_port'])
            self.req(self.admin_port,'/v1/news',extra={'X-API-Key':self.key})

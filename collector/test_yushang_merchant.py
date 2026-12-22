"""HTTP and transaction tests; fresh temp SQLite, loopback ephemeral ports, no real admin/vault/upstream."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, ExitStack
from datetime import datetime, timedelta, timezone
import http.client
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import yushang_collector as hub
from yushang_access import yushang_key_action
from yushang_signals import yushang_signal_request, yushang_signal_ingest
import yushang_markets
from yushang_rss import YushangRawItem

_YUSHANG_SECRET = 'ata_'+'1'*64
_YUSHANG_SESSION = '/v1/session'
_YUSHANG_NEWS = '/v1/news'
_YUSHANG_RULES = '/v1/signals/rules'
_YUSHANG_ADMIN = '/admin/api/merchant'
_YUSHANG_PRIVATE = _YUSHANG_ADMIN+'/entitlements'


class TestYushangMerchant(unittest.TestCase):
    def setUp(self):
        self.yushang_stack = ExitStack()
        self.addCleanup(self.yushang_stack.close)
        self.yushang_dir = Path(self.yushang_stack.enter_context(tempfile.TemporaryDirectory()))
        self.yushang_db = self.yushang_dir/'isolated.sqlite3'
        hub.yushang_init_db(self.yushang_db)
        self.yushang_old = yushang_key_action(self.yushang_db,{'action':'create','name':'old personal fixture','scope':'write'})['api_key']
        yushang_signal_request(self.yushang_db,'POST',_YUSHANG_RULES,'',{'name':'legacy'})
        self.yushang_legacy = self.yushang_snapshot()
        self.yushang_control = self.yushang_stack.enter_context(hub.YushangServer(0,self.yushang_db,[],lan=False))
        self.yushang_control.admin = SimpleNamespace(server=self.yushang_control,csrf='csrf-fixture',db=self.yushang_db)
        self.yushang_control.yushang_gateway_ready.set()
        self.yushang_gateway = self.yushang_stack.enter_context(self.yushang_control.yushang_serve_merchant(0,_YUSHANG_SECRET,0))
        self.yushang_thread = threading.Thread(target=self.yushang_control.serve_forever,daemon=True)
        self.yushang_thread.start()
        self.yushang_stack.callback(self.yushang_thread.join)
        self.yushang_stack.callback(self.yushang_control.shutdown)

    def yushang_snapshot(self):
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn:
            return [yushang_conn.execute('SELECT * FROM '+yushang_table).fetchall()
                    for yushang_table in ('yushang_api_keys','yushang_signal_rules','yushang_signal_hits')]

    def yushang_http(self,yushang_method,yushang_path,yushang_body=None,*,yushang_control=False,yushang_private=False,yushang_headers=None):
        yushang_port = self.yushang_control.server_port if yushang_control else self.yushang_control.yushang_manage_port if yushang_private else self.yushang_gateway.server_port
        yushang_all = dict(yushang_headers or {})
        if yushang_body is not None:
            yushang_all.setdefault('Content-Type','application/json')
        with closing(http.client.HTTPConnection('127.0.0.1',yushang_port,timeout=6)) as yushang_http:
            yushang_http.request(yushang_method,yushang_path,json.dumps(yushang_body) if yushang_body is not None else None,yushang_all)
            yushang_response = yushang_http.getresponse()
            yushang_payload = yushang_response.read()
            return yushang_response.status, json.loads(yushang_payload) if yushang_response.getheader('Content-Type','').startswith('application/json') else yushang_payload, dict(yushang_response.getheaders())

    def yushang_manage(self,yushang_action,yushang_ref=None,yushang_event='fixture-event',yushang_local=False,**yushang_more):
        yushang_payload = {'action':yushang_action,**yushang_more}
        if yushang_action!='status':
            yushang_payload['event_id']=yushang_event
        if yushang_ref is not None:
            yushang_payload['customer_ref']=yushang_ref
        yushang_headers = {'Origin':f'http://127.0.0.1:{self.yushang_control.server_port}','X-Antitone-CSRF':'csrf-fixture'} if yushang_local else {'Authorization':'Bearer '+_YUSHANG_SECRET}
        return self.yushang_http('POST',_YUSHANG_ADMIN if yushang_local else _YUSHANG_PRIVATE,yushang_payload,yushang_control=yushang_local,
                                 yushang_private=not yushang_local,yushang_headers=yushang_headers)

    def yushang_issue(self,yushang_ref,**yushang_more):
        yushang_status,yushang_body,_=self.yushang_manage('open',yushang_ref,'open-'+yushang_ref,**yushang_more)
        self.assertEqual(yushang_status,200,yushang_body)
        self.assertIn('api_key',yushang_body)
        return yushang_body

    def yushang_session(self,yushang_secret,yushang_client='a',yushang_action='open',yushang_takeover=False):
        yushang_headers = {'X-API-Key':yushang_secret} if yushang_action=='open' else {'Authorization':'Bearer '+yushang_secret}
        return self.yushang_http('POST',_YUSHANG_SESSION,{'action':yushang_action,'client_id':yushang_client*32,'takeover':yushang_takeover},yushang_headers=yushang_headers)

    def yushang_read(self,yushang_path,yushang_token,**yushang_kw):
        return self.yushang_http('GET',yushang_path,yushang_headers={'Authorization':'Bearer '+yushang_token},**yushang_kw)

    def yushang_plan(self,yushang_id,**yushang_more):
        yushang_status,yushang_body,_=self.yushang_manage('save_plan',yushang_event='plan-'+yushang_id,yushang_local=True,
            **{'plan_id':yushang_id,'name':yushang_id,'seats':1,'rpm':120,'parallel':6,'signals_write':True,'takeover':True,**yushang_more})
        self.assertEqual(yushang_status,200,yushang_body)

    def test_yushang_separation_and_old_mode(self):
        yushang_first=self.yushang_issue('fixture')
        yushang_status,yushang_open,_=self.yushang_session(yushang_first['api_key'])
        self.assertEqual(yushang_status,200)
        yushang_token=yushang_open['token']
        self.assertEqual(yushang_open['customer_id'],yushang_first['customer_id'])
        self.assertEqual(yushang_open['ttl'],90)
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_token)[0],200)
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_token,yushang_control=True)[0],404)
        self.assertEqual(self.yushang_session(self.yushang_old)[0],401)
        for yushang_key in (self.yushang_old,yushang_first['api_key'],_YUSHANG_SECRET):
            self.assertEqual(self.yushang_http('GET',_YUSHANG_NEWS,yushang_headers={'X-API-Key':yushang_key})[0],401)
        for yushang_path in ('/admin','/docs',_YUSHANG_ADMIN,'/healthz','/v1/system/version','/v1/%73ession','/v1/news/../admin'):
            self.assertEqual(self.yushang_read(yushang_path,yushang_token)[0],404)
        for yushang_path in ('/admin','/admin/yushang_merchant.js','/admin/yushang_merchant.css'):
            self.assertEqual(self.yushang_http('GET',yushang_path,yushang_control=True)[0],200)
        self.assertEqual(self.yushang_http('GET','/admin',yushang_control=True,yushang_headers={'X-Forwarded-For':'127.0.0.1'})[0],403)
        self.assertEqual(self.yushang_http('GET',_YUSHANG_NEWS,yushang_headers={'Origin':'http://127.0.0.1:9999','Authorization':'Bearer '+yushang_token})[0],403)
        self.assertEqual(self.yushang_http('POST',_YUSHANG_PRIVATE,{'action':'status','customer_ref':'fixture'},yushang_private=True,yushang_headers={'Authorization':'Bearer '+yushang_token})[0],401)
        self.assertEqual(self.yushang_http('POST',_YUSHANG_PRIVATE,{'action':'status','customer_ref':'fixture'},yushang_control=True,yushang_headers={'Authorization':'Bearer '+_YUSHANG_SECRET})[0],404)
        for yushang_path in ('/admin','/docs','/admin/api/state',_YUSHANG_ADMIN,'/v1/news'):
            self.assertEqual(self.yushang_http('GET',yushang_path,yushang_private=True,yushang_headers={'Authorization':'Bearer '+_YUSHANG_SECRET})[0],404)
        self.assertEqual(self.yushang_manage('save_plan',yushang_event='forbidden')[0],400)
        self.assertEqual(self.yushang_http('POST',_YUSHANG_ADMIN,{'action':'open'},yushang_control=True,yushang_headers={'Authorization':'Bearer '+_YUSHANG_SECRET})[0],403)
        self.assertEqual(self.yushang_http('GET','/admin/api/keys',yushang_control=True)[0],404)
        self.assertEqual(self.yushang_snapshot(),self.yushang_legacy)
        # The isolated fixture opened with personal credentials still uses the legacy tables.
        with hub.YushangServer(0,self.yushang_db,[],lan=False) as yushang_personal:
            yushang_personal.admin = SimpleNamespace(server=yushang_personal,csrf='fixture',db=self.yushang_db)
            yushang_thread=threading.Thread(target=yushang_personal.serve_forever,daemon=True)
            yushang_thread.start()
            try:
                with closing(http.client.HTTPConnection('127.0.0.1',yushang_personal.server_port,timeout=3)) as yushang_http:
                    yushang_http.request('GET',_YUSHANG_RULES,headers={'X-API-Key':self.yushang_old})
                    yushang_result=yushang_http.getresponse()
                    self.assertEqual(yushang_result.status,200)
                    self.assertEqual([yushang_rule['name'] for yushang_rule in json.load(yushang_result)['rules']],['legacy'])
                    yushang_http.request('GET',_YUSHANG_ADMIN)
                    yushang_result=yushang_http.getresponse()
                    yushang_body=json.load(yushang_result)
                    self.assertEqual(yushang_result.status,200,yushang_body)
                    self.assertFalse(yushang_body['enabled'])
            finally:
                yushang_personal.shutdown()
                yushang_thread.join()

    def test_yushang_idempotency_and_management(self):
        with ThreadPoolExecutor(max_workers=12) as yushang_pool:
            yushang_all=list(yushang_pool.map(lambda yushang_unused:self.yushang_manage('open','same','same-event'),range(12)))
        self.assertEqual([yushang_status for yushang_status,_,_ in yushang_all],[200]*12)
        yushang_issue=[yushang_body for _,yushang_body,_ in yushang_all if 'api_key' in yushang_body]
        self.assertEqual(len(yushang_issue),1)
        self.assertEqual(len({yushang_body['customer_id'] for _,yushang_body,_ in yushang_all}),1)
        self.assertEqual(self.yushang_manage('open','different','same-event')[0],409)
        self.assertEqual(self.yushang_manage('open','same','another-event')[0],409)
        yushang_first=yushang_issue[0]['api_key']
        yushang_token=self.yushang_session(yushang_first)[1]['token']
        self.assertEqual(self.yushang_manage('pause','same','pause-event')[0],200)
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_token)[0],401)
        self.assertEqual(self.yushang_session(yushang_first)[0],403)
        self.assertEqual(self.yushang_manage('resume','same','resume-event')[0],200)
        yushang_token=self.yushang_session(yushang_first)[1]['token']
        yushang_new=self.yushang_manage('reset','same','reset-event')[1]['api_key']
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_token)[0],401)
        self.assertEqual(self.yushang_session(yushang_first)[0],401)
        self.assertNotIn('api_key',self.yushang_manage('reset','same','reset-event')[1])
        yushang_new_token=self.yushang_session(yushang_new)[1]['token']
        self.assertEqual(self.yushang_manage('end_sessions','same','end-event')[0],200)
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_new_token)[0],401)
        self.assertEqual(self.yushang_manage('revoke','same','revoke-event')[0],200)
        self.assertEqual(self.yushang_session(yushang_new)[0],401)
        self.assertEqual(self.yushang_manage('resume','same','resume-again')[0],409)
        yushang_status,yushang_state,_=self.yushang_http('GET',_YUSHANG_ADMIN,yushang_control=True)
        self.assertEqual(yushang_status,200,yushang_state)
        self.assertEqual(len(yushang_state['customers']),1)
        self.assertEqual(self.yushang_http('GET',_YUSHANG_ADMIN+'?after='+yushang_state['customers'][0]['customer_id'],yushang_control=True)[1]['customers'],[])
        self.assertEqual(self.yushang_http('GET',_YUSHANG_ADMIN+'?after',yushang_control=True)[:2],(400,{'error':'invalid_cursor'}))
        self.assertEqual(yushang_state['customers'][0]['online'],0)
        self.assertEqual(yushang_state['customers'][0]['status'],'revoked')
        self.assertEqual({yushang_row['action'] for yushang_row in yushang_state['audit']},{'open','pause','resume','reset','end_sessions','revoke'})
        for yushang_secret in (yushang_first,yushang_new,yushang_token,yushang_new_token,_YUSHANG_SECRET):
            self.assertNotIn(yushang_secret,json.dumps(yushang_state))
            self.assertNotIn(yushang_secret.encode(),self.yushang_db.read_bytes())

    def test_yushang_expiry_and_extension(self):
        yushang_now=int(time.time())
        yushang_first=self.yushang_issue('expires',expires_at=yushang_now+200)
        yushang_key=yushang_first['api_key']
        yushang_token=self.yushang_session(yushang_key)[1]['token']
        with self.yushang_control.yushang_merchant.yushang_transaction() as yushang_conn:
            yushang_conn.execute('UPDATE yushang_merchant_customers SET expires_at=? WHERE customer_id=?',(yushang_now-1,yushang_first['customer_id']))
        self.assertEqual(self.yushang_session(yushang_key)[:2],(403,{'error':'expired'}))
        self.assertEqual(self.yushang_session(yushang_token,yushang_action='renew')[:2],(403,{'error':'expired'}))
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_token)[:2],(403,{'error':'expired'}))
        with ThreadPoolExecutor(max_workers=6) as yushang_pool:
            yushang_all=list(yushang_pool.map(lambda yushang_unused:self.yushang_manage('extend','expires','extend-once',expires_at=yushang_now+400),range(6)))
        self.assertEqual({yushang_body['expires_at'] for _,yushang_body,_ in yushang_all},{yushang_now+400})
        self.assertEqual(sum(not yushang_body.get('replayed') for _,yushang_body,_ in yushang_all),1)
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_token)[0],401)
        self.assertEqual(self.yushang_session(yushang_key)[1]['expires_at'],yushang_now+400)

    def test_yushang_local_duration_renewal(self):
        for yushang_bad in (0,True,1.5,36501,None,'30'):
            self.assertEqual(self.yushang_manage('open','bad','bad-event',True,duration_days=yushang_bad)[0],400)
        self.assertEqual(self.yushang_manage('open','bad','both',True,duration_days=1,expires_at=None)[0],400)
        self.assertEqual(self.yushang_manage('open','bad','private',duration_days=1)[0],400)
        yushang_first=self.yushang_manage('open','trial-1','trial-open',True,duration_days=7)[1]
        self.assertEqual(yushang_first['expires_at'],yushang_first['created_at']+7*86400)
        yushang_lease=self.yushang_session(yushang_first['api_key'])[1]['token']
        with ThreadPoolExecutor(max_workers=3) as yushang_pool:
            yushang_replies=list(yushang_pool.map(lambda _:self.yushang_manage('extend','trial-1','same-renew',True,duration_days=30)[1],range(3)))
        self.assertEqual(sum(not yushang_r.get('replayed') for yushang_r in yushang_replies),1)
        self.assertTrue(all(yushang_r['expires_at']==yushang_first['expires_at']+30*86400 and 'api_key' not in yushang_r for yushang_r in yushang_replies))
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_lease)[0],200)
        self.assertEqual(self.yushang_manage('extend','trial-1','same-renew',True,duration_days=90)[0],409)
        self.yushang_manage('pause','trial-1','stop-1',True)
        self.assertEqual(self.yushang_manage('extend','trial-1','paused',True,duration_days=1)[1]['status'],'paused')
        self.yushang_manage('resume','trial-1','resume-1',True)
        with self.yushang_control.yushang_merchant.yushang_transaction() as yushang_conn:
            yushang_conn.execute('UPDATE yushang_merchant_customers SET expires_at=1')
        yushang_restart=self.yushang_manage('extend','trial-1','after-expiry',True,duration_days=7)[1]
        self.assertEqual(yushang_restart['expires_at'],yushang_restart['updated_at']+7*86400)
        self.assertEqual(self.yushang_session(yushang_first['api_key'])[0],200)
        self.assertIsNone(self.yushang_manage('extend','trial-1','long',True,expires_at=None)[1]['expires_at'])
        self.assertEqual(self.yushang_manage('extend','trial-1','short',True,duration_days=1)[0],409)

    def test_yushang_customer_filters_and_totals(self):
        def yushang_list(yushang_q=''):
            return self.yushang_http('GET',_YUSHANG_ADMIN+yushang_q,yushang_control=True)
        self.assertEqual(yushang_list()[1]['summary']['total'],0)
        for yushang_bad in ('?state=other','?state=all&state=active','?q=a&q=b','?q='+'0'*81,'?after=short','?q=%00'):
            self.assertEqual(yushang_list(yushang_bad)[0],400)
        yushang_first=self.yushang_manage('open','Sample_1','a1',True,duration_days=7)[1]
        yushang_token=self.yushang_session(yushang_first['api_key'])[1]['token']
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_token)[0],200)
        for yushang_status in ('paused','revoked','expired'):
            self.yushang_issue(yushang_status)
        self.yushang_manage('pause','paused','stop-paused')
        self.yushang_manage('revoke','revoked','stop-revoked')
        with self.yushang_control.yushang_merchant.yushang_transaction() as yushang_db:
            yushang_db.execute("UPDATE yushang_merchant_customers SET expires_at=1 WHERE customer_ref='expired'")
            yushang_db.executemany('''INSERT INTO yushang_merchant_customers(customer_id,customer_ref,plan_id,status,generation,created_at,updated_at)
                VALUES(?,?,'default','active',1,1,1)''',[(f'{yushang_i:032x}',f'bulk-{yushang_i}') for yushang_i in range(101)])
        yushang_page=yushang_list('?q=BULK&state=active')[1]
        self.assertEqual(yushang_page['summary'],dict(total=105,active=102,online=1,expiring=1,expired=1,paused=1,revoked=1,matched=101))
        self.assertEqual(len(yushang_page['customers']),100)
        yushang_end=yushang_list('?q=BULK&state=active&after='+yushang_page['next_cursor'])[1]
        self.assertEqual(yushang_end['summary'],yushang_page['summary'])
        self.assertEqual(len(yushang_end['customers']),1);self.assertIsNone(yushang_end['next_cursor'])
        for yushang_state in ('online','expiring','expired','paused','revoked'):
            yushang_hit=yushang_list('?state='+yushang_state)[1]
            self.assertEqual(yushang_hit['summary']['matched'],1)
            self.assertEqual(yushang_hit['customers'][0]['customer_ref'],'Sample_1' if yushang_state in ('online','expiring') else yushang_state)
        self.assertEqual(yushang_list('?q=pLe_')[1]['customers'][0]['limits']['accepted'],1)
        self.assertEqual(yushang_list('?q=%25')[1]['summary']['matched'],0)

    def test_yushang_parallel_seat_takeover_renew_release(self):
        yushang_key=self.yushang_issue('seat')['api_key']
        with ThreadPoolExecutor(max_workers=2) as yushang_pool:
            yushang_result=list(yushang_pool.map(lambda yushang_client:self.yushang_session(yushang_key,yushang_client),('a','b')))
        self.assertEqual(sorted(yushang_item[0] for yushang_item in yushang_result),[200,409])
        yushang_winner='a' if yushang_result[0][0]==200 else 'b'
        yushang_loser='b' if yushang_winner=='a' else 'a'
        yushang_old=next(yushang_body['token'] for yushang_status,yushang_body,_ in yushang_result if yushang_status==200)
        self.assertEqual(self.yushang_session(yushang_key,yushang_winner)[0],409)
        self.assertEqual(self.yushang_session(yushang_old,yushang_loser,'renew')[0],401)
        self.assertEqual(self.yushang_session(yushang_old,yushang_winner,'renew')[1]['token'],yushang_old)
        yushang_new=self.yushang_session(yushang_key,yushang_loser,yushang_takeover=True)[1]['token']
        self.assertEqual(self.yushang_session(yushang_old,yushang_winner,'renew')[0],401)
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_old)[0],401)
        self.assertEqual(self.yushang_session(yushang_key,yushang_winner,yushang_takeover=True)[0],429)
        self.assertEqual(self.yushang_session(yushang_new,yushang_loser,'release')[0],200)
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_new)[0],401)
        self.assertEqual(self.yushang_session(yushang_key,yushang_winner)[0],409)
        self.assertEqual(self.yushang_session(yushang_key,'c')[0],200)
        with self.yushang_control.yushang_merchant.yushang_transaction() as yushang_conn:
            yushang_conn.execute('UPDATE yushang_merchant_sessions SET lease_until=?',(int(time.time())-1,))
        self.assertEqual(self.yushang_session(yushang_key,'d')[0],200)

    def test_yushang_customer_rules_hits_and_same_ids(self):
        self.yushang_plan('write')
        yushang_tokens=[self.yushang_session(self.yushang_issue(yushang_ref,plan_id='write')['api_key'])[1]['token']
                        for yushang_ref in ('alpha','beta')]
        def yushang_write(yushang_index,yushang_method,yushang_path,yushang_body=None):
            return self.yushang_http(yushang_method,yushang_path,yushang_body,yushang_headers={'Authorization':'Bearer '+yushang_tokens[yushang_index]})
        self.assertEqual(yushang_write(1,'PATCH',_YUSHANG_RULES+'/1',{'name':'wrong'})[0],404)
        for yushang_index,yushang_name in enumerate(('alpha','beta')):
            self.assertEqual(yushang_write(yushang_index,'POST',_YUSHANG_RULES,{'name':yushang_name,'min_imp':0,'keywords':[yushang_name]})[1]['id'],1)
        self.assertEqual(yushang_write(1,'POST',_YUSHANG_RULES,{'name':'forged','customer_id':'alpha'})[0],400)
        self.assertEqual(self.yushang_read(_YUSHANG_RULES+'?customer_id=alpha',yushang_tokens[1])[0],400)
        with closing(hub.yushang_db(self.yushang_db)) as yushang_conn,yushang_conn:
            yushang_when=(datetime.now(timezone.utc)-timedelta(seconds=5)).isoformat()
            for yushang_name in ('alpha','beta'):
                self.assertEqual(yushang_signal_ingest(yushang_conn,{'id':yushang_name,'title':yushang_name,'published_at':yushang_when},yushang_merchant=True),1)
        for yushang_index,yushang_name in enumerate(('alpha','beta')):
            self.assertEqual([yushang_hit['title'] for yushang_hit in self.yushang_read(_YUSHANG_RULES+'/hits',yushang_tokens[yushang_index])[1]['hits']],[yushang_name])
        self.assertEqual(yushang_write(1,'DELETE',_YUSHANG_RULES+'/1')[0],200)
        self.assertEqual(self.yushang_read(_YUSHANG_RULES,yushang_tokens[0])[1]['rules'][0]['name'],'alpha')
        self.assertEqual(self.yushang_read(_YUSHANG_RULES+'/hits',yushang_tokens[1])[1]['hits'],[])
        self.assertEqual(self.yushang_snapshot(),self.yushang_legacy)
        yushang_readonly=self.yushang_session(self.yushang_issue('readonly')['api_key'])[1]['token']
        self.assertEqual(self.yushang_http('POST',_YUSHANG_RULES,{'name':'no'},yushang_headers={'Authorization':'Bearer '+yushang_readonly})[:2],(403,{'error':'write_forbidden'}))

    def test_yushang_news_history_bound_applies_to_detail_and_cursor(self):
        yushang_time=datetime.now(timezone.utc)
        yushang_source=hub.YushangSource('offline fixture',None,None,'',300)
        yushang_items=[YushangRawItem('https://news.invalid/'+yushang_label,yushang_title,'',None,yushang_time-timedelta(days=yushang_days))
                       for yushang_label,yushang_title,yushang_days in [('now','近期新闻测试标题',1),('old','历史老新闻不同标题',31)]]
        self.assertEqual(hub._yushang_store(self.yushang_db,yushang_source,yushang_items,yushang_merchant=True)['inserted'],2)
        yushang_personal=hub.yushang_news(self.yushang_db,'limit=1')
        self.assertTrue(yushang_personal['has_more'])
        yushang_cursor=yushang_personal['next_cursor']
        yushang_old_id=hub.yushang_news(self.yushang_db,'cursor='+yushang_cursor)['items'][0]['id']
        yushang_token=self.yushang_session(self.yushang_issue('history')['api_key'])[1]['token']
        self.assertEqual(len(self.yushang_read(_YUSHANG_NEWS,yushang_token)[1]['items']),1)
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS+'?cursor='+yushang_cursor,yushang_token)[1]['items'],[])
        self.assertEqual(self.yushang_read(_YUSHANG_NEWS+'/'+yushang_old_id,yushang_token)[0],404)
        self.assertEqual(self.yushang_read('/v1/stories/'+yushang_old_id,yushang_token)[0],404)
        self.assertEqual(self.yushang_snapshot(),self.yushang_legacy)

    def test_yushang_limits_are_customer_wide(self):
        self.yushang_plan('limited',seats=2,rpm=2,parallel=1)
        yushang_key=self.yushang_issue('limits',plan_id='limited')['api_key']
        yushang_a=self.yushang_session(yushang_key,'a')[1]['token']
        yushang_b=self.yushang_session(yushang_key,'b')[1]['token']
        yushang_wait=threading.Event()
        yushang_entered=threading.Event()
        def yushang_market(yushang_path,yushang_query):
            yushang_entered.set()
            if not yushang_wait.wait(4):
                raise RuntimeError('test timed out')
            return {'quotes':[]}
        yushang_now=int(time.time())
        with patch('yushang_merchant.time.time',return_value=yushang_now), patch.object(yushang_markets,'yushang_market_request',side_effect=yushang_market):
            with ThreadPoolExecutor(max_workers=1) as yushang_pool:
                yushang_inflight=yushang_pool.submit(self.yushang_read,'/v1/quotes',yushang_a)
                try:
                    self.assertTrue(yushang_entered.wait(3))
                    self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_b)[1]['error'],'parallel_limited')
                finally:
                    yushang_wait.set()
                self.assertEqual(yushang_inflight.result()[0],200)
            self.assertEqual(self.yushang_read(_YUSHANG_NEWS,yushang_b)[0],200)
            yushang_code,yushang_result,yushang_headers=self.yushang_read(_YUSHANG_NEWS,yushang_a)
            self.assertEqual((yushang_code,yushang_result['error']),(429,'rate_limited'))
            self.assertIn('Retry-After',yushang_headers)
            yushang_view=self.yushang_http('GET',_YUSHANG_ADMIN,yushang_control=True)[1]['customers'][0]
            self.assertEqual(yushang_view['online'],2)
            self.assertEqual({yushang_field:yushang_view['limits'][yushang_field] for yushang_field in ('accepted','parallel_limited','rate_limited')},
                             {'accepted':2,'parallel_limited':1,'rate_limited':1})

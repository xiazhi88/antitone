"""Isolated LAN contract, lifecycle and HTTP authorization. Never touches the daily database."""
from pathlib import Path
from http.client import HTTPConnection
import tempfile, unittest, threading, json, sqlite3
from contextlib import closing
import yushang_collector as hub
from yushang_access import yushang_endpoint_allowed, yushang_key_action, yushang_key_scope

class YushangAccessTests(unittest.TestCase):
    def setUp(self):
        self.home=tempfile.TemporaryDirectory();self.addCleanup(self.home.cleanup)
        self.db=Path(self.home.name)/'isolated.db';hub.yushang_init_db(self.db)
        self.srv=hub.YushangServer(0,self.db,[])
        self.addCleanup(self.srv.server_close);self.addCleanup(self.srv.shutdown);self.addCleanup(self.srv.yushang_stop.set)
        threading.Thread(target=self.srv.serve_forever,daemon=True).start()
        self.port=self.srv.server_port;self.base=f'http://127.0.0.1:{self.port}'
    def call(self,status,path,key=None,body=None,extra=()):
        with closing(HTTPConnection('127.0.0.1',self.port,timeout=8)) as conn:
            conn.putrequest('GET' if body is None else 'POST',path)
            if key:conn.putheader('X-API-Key',key)
            for k,v in extra:conn.putheader(k,v)
            data=None
            if body is not None:
                data=json.dumps(body).encode();conn.putheader('Content-Type','application/json');conn.putheader('Content-Length',str(len(data)))
            conn.endheaders(data);reply=conn.getresponse();raw=reply.read();self.assertEqual(reply.status,status)
            return json.loads(raw)
    def test_key_storage_lifecycle(self):
        from yushang_admin import YushangAdmin
        self.srv.admin=YushangAdmin(self.srv,hub,start_paused=True)
        headers=[('Origin',self.base),('X-Antitone-CSRF',self.call(200,'/admin/api/state')['csrf'])]
        route='/admin/api/keys';cmd={'action':'create','name':'temporary'}
        self.call(403,route,body=cmd);self.call(403,route,extra=[('X-Forwarded-For','192.168.1.1')]);self.call(403,route,body=cmd,extra=[('Origin',self.base)])
        result=self.call(200,route,body=cmd,extra=headers);key=result['api_key'];self.assertEqual(result['scope'],'read')
        self.assertTrue(key.startswith('att_') and len(key)==68)
        hub.yushang_init_db(self.db)
        listing=self.call(200,route);self.assertEqual(len(listing['items']),1)
        self.assertFalse('digest' in str(listing) or key in str(listing) or key.encode() in self.db.read_bytes())
        self.call(200,'/v1/news',key);self.call(401,'/v1/news',key,extra=[('X-API-Key',key)])
        self.call(401,'/v1/news?api_key='+key);self.call(401,'/v1/news','att_'+'a'*64)
        self.call(403,'/v1/signals/rules',key,{'name':'test'})
        self.call(403,route,key,{'action':'create','name':'test'})
        cmd={'action':'revoke','id':result['id']};self.call(400,route,body=cmd,extra=headers)
        self.call(200,route,body={**cmd,'confirm':True},extra=headers);self.call(401,'/v1/news',key)
        self.assertTrue(self.call(200,route)['items'][0]['revoked_at'])
    def test_no_public_addresses(self):
        self.assertEqual(self.srv.server_address[0],'0.0.0.0')
        with hub.YushangServer(0,self.db,[],lan=False) as srv:self.assertEqual(srv.server_address[0],'127.0.0.1')
        for ip in ['10.33.0.7','172.16.0.1','172.31.1.55','192.168.12.1']:
            self.assertTrue(yushang_endpoint_allowed(ip,ip,ip+':8101',8101,True))
            self.assertFalse(yushang_endpoint_allowed(ip,ip,'localhost:8101',8101,True))
            self.assertFalse(yushang_endpoint_allowed(ip,ip,ip+':8101',8101,False))
        for ip in ['192.0.2.5','172.32.1.4','169.254.1.7','0.0.0.0','::1','100.64.0.1','invalid']:
            self.assertFalse(yushang_endpoint_allowed(ip,'10.0.0.1','10.0.0.1:8101',8101,True))
            self.assertFalse(yushang_endpoint_allowed('10.0.0.1',ip,ip+':8101',8101,True))
    def test_yushang_astock_read_only(self):
        from unittest.mock import patch
        yushang_key=yushang_key_action(self.db,{'name':'read-only','action':'create','scope':'read'})['api_key']
        for yushang_kind in ('zt','zb','ladder','lhb','auction'):
            yushang_path='/v1/astock/'+yushang_kind
            yushang_target='yushang_auction.yushang_auction_request' if yushang_kind=='auction' else 'yushang_astock.yushang_astock_request'
            with self.subTest(path=yushang_path),patch(yushang_target) as yushang_adapter:
                self.call(401,yushang_path)
                self.call(403,yushang_path,yushang_key,{'action':'write'})
                yushang_adapter.assert_not_called()
                yushang_adapter.return_value={'pool':[],'total':0,'status':'empty'}
                self.assertEqual(self.call(200,yushang_path,yushang_key)['pool'],[])
                self.assertEqual(yushang_adapter.call_args.args[:2],(yushang_path,''))
                yushang_adapter.side_effect=RuntimeError('private upstream message')
                self.assertNotIn('private',str(self.call(503,yushang_path,yushang_key)))
                yushang_adapter.side_effect=ValueError('invalid date')
                self.call(400,yushang_path+'?date=bad',yushang_key)
        self.call(404,'/v1/astock/private',yushang_key)
    def test_yushang_close_read_only(self):
        from unittest.mock import patch
        yushang_key = yushang_key_action(self.db,{'name':'report','action':'create','scope':'read'})['api_key']
        yushang_route = '/v1/market/close?date=2026-12-15'
        with patch('yushang_close.yushang_close_request') as yushang_archive:
            self.call(401,yushang_route)
            self.call(403,yushang_route,yushang_key,{'refresh':True})
            self.call(404,'/v1/market/close/raw',yushang_key)
            yushang_archive.assert_not_called()
            yushang_archive.return_value={'status':'pending','trade_date':'2026-12-15'}
            self.assertEqual(self.call(200,yushang_route,yushang_key),yushang_archive.return_value)
            yushang_archive.assert_called_once_with(self.db,'date=2026-12-15')
            yushang_archive.side_effect=sqlite3.Error('do not disclose')
            self.assertNotIn('disclose',str(self.call(503,yushang_route,yushang_key)))

    def test_all_data_requires_auth(self):
        for path in ['/v1/news','/v1/stories/a','/v1/quotes','/v1/market/breadth','/v1/briefing','/v1/briefing/history','/v1/calendar','/v1/signals/rules','/v1/themes/overview','/v1/stocks/kline','/v1/research/reports','/v1/entities/600519/financials']:
            self.call(401,path)
        self.call(401,'/v1/signals/rules',body={'name':'test'});self.call(200,'/healthz')
        self.call(403,'/v1/news',extra=[('Host','example.org')]);
        key=yushang_key_action(self.db,{'name':'desktop','action':'create','scope':'write'})['api_key']
        self.call(200,'/v1/signals/rules',key,{'name':'test'});self.call(403,'/v1/signals/rules',key,{'name':'test'},[('Origin','http://localhost')]);self.assertEqual(len(self.call(200,'/v1/signals/rules',key)['rules']),1)
        other=Path(self.home.name)/'other.db';hub.yushang_init_db(other);self.assertIsNone(yushang_key_scope(other,[key]))

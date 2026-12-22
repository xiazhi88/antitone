"""Full local adapter -> SQLite -> HTTP read and rule checks. No internet required."""
import unittest, json, tempfile, threading, time
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, build_opener, ProxyHandler
from urllib.error import HTTPError
from unittest.mock import patch
import yushang_collector as hub
from yushang_access import yushang_key_action
from yushang_rss import YushangRawItem

class YushangIntegration(unittest.TestCase):
    def setUp(self):
        d=tempfile.TemporaryDirectory(); self.addCleanup(d.cleanup); self.db=Path(d.name)/'test.sqlite3';hub.yushang_init_db(self.db)
        self.yushang_api_key=yushang_key_action(self.db,{'action':'create','name':'qa','scope':'write'})['api_key']
        self.http=hub.YushangServer(0,self.db,[]);self.addCleanup(self.http.server_close)
        self.worker=threading.Thread(target=self.http.serve_forever,daemon=True);self.worker.start();self.addCleanup(self.http.shutdown)
        self.base='http://127.0.0.1:'+str(self.http.server_port)
        self.yushang_opener=build_opener(ProxyHandler({}))
    def req(self,url,method='GET',body=None,headers=None):
        yushang_headers={'Content-Type':'application/json'}
        if url.startswith('/v1/'):yushang_headers['X-API-Key']=self.yushang_api_key
        yushang_headers.update(headers or {})
        r=Request(self.base+url,method=method,data=json.dumps(body).encode() if body else None,headers=yushang_headers)
        with self.yushang_opener.open(r,timeout=5) as res:return json.load(res)
    def test_only_health_is_anonymous_with_no_admin(self):
        self.assertEqual(self.req('/healthz')['status'],'ok')
        for yushang_request in (
            Request(self.base+'/v1/news'),
            Request(self.base+'/v1/signals/rules',data=b'{"name":"anonymous"}',headers={'Content-Type':'application/json'}),
        ):
            with self.assertRaises(HTTPError) as yushang_err:
                self.yushang_opener.open(yushang_request,timeout=5)
            with yushang_err.exception as yushang_reply:
                self.assertEqual(yushang_reply.code,401)
        with self.assertRaises(HTTPError) as yushang_err:
            self.req('/docs')
        with yushang_err.exception as yushang_reply:
            self.assertEqual(yushang_reply.code,404)
    def test_disclosure_and_hits(self):
        path='/v1/signals/rules'; rule={'name':'测试公告','min_imp':0,'direction':'all','keywords':['回购']}
        with self.assertRaises(HTTPError) as err: self.req(path,'POST',rule,{'Origin':'https://example.org'})
        self.assertEqual(err.exception.code,403);created=self.req(path,'POST',rule);self.assertEqual(self.req(path)['rules'][0]['id'],created['id'])
        raw=YushangRawItem('https://static.cninfo.com.cn/finalpage/2026-12-12/12345678.PDF','星海电子拟回购2亿元股份','测试摘要','600001',datetime.now(timezone.utc))
        with patch('yushang_china.yushang_collect_channel',return_value=[raw]):
            source=hub.channel_sources(['cninfo'])[0];self.assertEqual(hub.yushang_collect(self.db,source)['inserted'],1);self.assertEqual(hub.yushang_collect(self.db,source)['duplicates'],1)
        news=self.req('/v1/news?ticker=600001')['items'];self.assertEqual(len(news),1);self.assertEqual(news[0]['tickers'],['600001']);self.assertEqual(self.req('/v1/news/'+news[0]['id'])['source']['url'],raw.yushang_link)
        self.assertEqual(len(self.req(path+'/hits?since_minutes=60')['hits']),1)
        target=path+'/'+str(created['id']);self.req(target,'PATCH',{'enabled':False});self.assertFalse(self.req(path)['rules'][0]['enabled']);self.req(target,'DELETE');self.assertEqual(self.req(path)['rules'],[])
    def test_calendar_quotes_and_upstream_failure(self):
        with patch('yushang_calendar.yushang_calendar_request',return_value={'items':[],'partial':True}):self.assertTrue(self.req('/v1/calendar?limit=60')['partial'])
        with patch('yushang_markets.yushang_market_request',return_value={'test':True}) as api:
            for url in ['/v1/quotes?symbols=sz300750','/v1/entities/300750/fundamentals','/v1/company-profile?ticker=300750','/v1/stocks/kline?codes=300750']:
                self.assertTrue(self.req(url)['test'])
            api.side_effect=RuntimeError('fixture')
            with self.assertRaises(HTTPError) as err:self.req('/v1/quotes?symbols=sz300750')
            self.assertEqual(err.exception.code,503);self.assertEqual(self.req('/healthz')['status'],'ok')

    def test_filtered_cursor_and_current_response_time(self):
        source=hub.channel_sources(['cninfo'])[0]
        rows=[YushangRawItem('https://static.cninfo.com.cn/finalpage/2026-12-12/1234567%d.PDF'%i,
                             '星海电子回购进度%d'%i, '', '600001', datetime(2026,12,12,i,tzinfo=timezone.utc)) for i in (1,2)]
        with patch('yushang_china.yushang_collect_channel',return_value=rows):
            self.assertEqual(hub._yushang_read_source(self.db,source)['latest_article'],'2026-12-12T02:00:00.000000Z')
        with patch('yushang_china.yushang_collect_channel',return_value=rows[:1]):
            self.assertEqual(hub._yushang_read_source(self.db,source)['latest_article'],'2026-12-12T01:00:00.000000Z')
        first=self.req('/v1/news?ticker=600001&limit=1');token=first['next_cursor']
        self.assertTrue(token)
        self.assertEqual(len(self.req('/v1/news?ticker=600001&cursor='+token)['items']),1)
        for prefix in ('','ticker=600002&'):
            with self.assertRaises(HTTPError) as err:self.req('/v1/news?'+prefix+'cursor='+token)
            self.assertEqual(err.exception.code,400)

    def test_legacy_rss_rejects_dtd_and_invalid_bytes(self):
        from yushang_rss import yushang_parse_feed, YushangFeedError
        for codec,raw,title in [('GBK',b'\xb2\xc6\xbe\xad','财经'),('GB18030',b'\xb2\xc6\xbe\xad','财经'),('Big5',b'\xb0\x5d\xb8\x67','財經')]:
            header=('<?xml version="1.0" encoding="'+codec+'"?>').encode()
            xml=b'<rss><channel><item><title>'+raw+b'</title></item></channel></rss>'
            self.assertEqual(yushang_parse_feed(header+xml,'')[0].yushang_title,title)
            for bad in (header+b'<!DOCTYPE rss>'+xml,header+xml.replace(raw,b'\xff')):
                with self.assertRaises(YushangFeedError):yushang_parse_feed(bad,'')

"""Cross the real projection, SQLite cursor, HTTP and alert boundary with no Internet."""
import json, tempfile, threading, unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import build_opener, ProxyHandler, Request
from unittest.mock import patch
import yushang_collector as hub
from yushang_access import yushang_key_action
from yushang_overviews import yushang_overview
from yushang_rss import YushangRawItem


class YushangWindowTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup)
        self.db=Path(tmp.name)/'window.sqlite';hub.yushang_init_db(self.db)
        self.now=datetime.now(timezone.utc)
        source=hub.YushangSource('本机回放',None,None,'',60)
        rows=[YushangRawItem('https://example.invalid/'+str(i),'固态电池订单增长，营收与净利润上升 '+str(i),'新能源股价、并购和业绩预告',None,self.now-timedelta(minutes=t)) for i,t in enumerate([15,30,160,500,-10])]
        hub._yushang_store(self.db,source,rows)
        self.result=dict(schema_version=3,taxonomy_codes=['topic.energy','sector.new_energy'],themes=[dict(code='theme.solid_battery',confidence=.8)],importance=4,sentiment=-.5,summary='回放标注摘要',keywords=['材料'],direction_confidence=.8,sectors=['新能源'],tickers=['600001'],finance_relevance=.8,content_type='report',event_type='event.operations',entities=[dict(canonical_name='电池厂')],market_impacts=[dict(market_code='market.cn_equity',relation='spillover',rationale='成本变化影响供应链')])
        with closing(hub.yushang_db(self.db)) as db,db:
            self.ids=[r[0] for r in db.execute('select yushang_id from yushang_news order by yushang_seq')]
            for i,k in enumerate(self.ids):
                if i!=3:db.execute('insert into yushang_ai_results values (?,?,1,?)',(k,json.dumps(self.result),hub._yushang_iso(self.now)))

    def query(self,**kw):return hub.yushang_news(self.db,urlencode(kw))

    def test_window(self):
        for kind in ['themes','sectors']:
            payload=yushang_overview(self.db,'/v1/'+kind+'/overview','window=2h',yushang_now=self.now)
            r=payload[kind][0];self.assertEqual((r['news_count'],r['previous_count'],r['risk_count']),(2,1,2))
            self.assertEqual(r['quality'],1);self.assertEqual(r['sentiment_weighted'],-.5)
            self.assertEqual(r['top_tickers'],[]);self.assertTrue(r['top_story_id']);self.assertEqual(r['impact_counts'],{'market.cn_equity':2})
            self.assertIsNone(payload[kind][-1]['sentiment_weighted'])
            for window in ('24h','7d'):
                self.assertEqual(yushang_overview(self.db,'/v1/'+kind+'/overview','window='+window,yushang_now=self.now)[kind][0]['news_count'],3)

    def test_filtered_cursor_story_and_entities(self):
        args={'sector':'sector.new_energy','topic':'topic.energy','theme':'theme.solid_battery','min_importance':4,'event_type':'event.operations','market':'market.cn_equity','entity':'电池厂','impact_relation':'spillover','q':'回放标注','limit':2}
        page=self.query(**args);self.assertEqual(len(page['items']),2);self.assertTrue(page['has_more'])
        more=self.query(cursor=page['next_cursor'],**args);self.assertEqual(len(more['items']),2);self.assertFalse(more['has_more'])
        self.assertEqual(len(self.query(sector='新能源')['items']),4)
        self.assertEqual(self.query(market='market.cn_equity',impact_relation='direct')['items'],[])
        self.assertEqual(self.query(origin_market='market.cn_equity')['items'],[])
        self.assertEqual(len(self.query(classification_status='unannotated')['items']),1)
        row=page['items'][0];self.assertIn(row,self.query(story_id=row['story_id'])['items'])
        self.assertIn(row,hub.yushang_story(self.db,row['id'])['items'])
        for change in ({'sector':'sector.energy','cursor':page['next_cursor']},{'min_importance':0},{'min_importance':'4.5'},{'theme':'a!'},{'impact_relation':'any'}):
            with self.assertRaises(ValueError):self.query(**{**args,**change})

    def test_stale_proxy(self):
        with patch('yushang_overviews.yushang_market_request',return_value={'quotes':[{'symbol':'sh515030','stale':True,'price':1.0}]}) as fetch:
            self.assertEqual(yushang_overview(self.db,'/v1/sectors/sector.macro/quote','')['quotes'],[]);fetch.assert_not_called()
            q=yushang_overview(self.db,'/v1/sectors/sector.new_energy/quote','')['quotes'][0];self.assertTrue(q['is_proxy'] and q['stale']);fetch.assert_called_once_with('/v1/quotes','symbols=sh515030')

    def test_http_and_invalid(self):
        yushang_headers={'X-API-Key':yushang_key_action(self.db,{'action':'create','name':'qa','scope':'write'})['api_key']}
        with hub.YushangServer(0,self.db,[]) as srv:
            thread=threading.Thread(target=srv.serve_forever,daemon=True);thread.start()
            try:
                op=build_opener(ProxyHandler({}));base='http://127.0.0.1:'+str(srv.server_port)
                for path in ['/v1/themes/overview?window=7d','/v1/sectors/overview?window=24h','/v1/sectors/sector.macro/quote','/v1/news?theme=theme.solid_battery','/v1/news/'+self.ids[0]]:
                    with op.open(Request(base+path,headers=yushang_headers),timeout=4) as reply:self.assertEqual(reply.status,200)
                for query in ['window=12d','window=2h&window=24h','other=1','window=']:
                    with self.assertRaises(HTTPError) as err:op.open(Request(base+'/v1/sectors/overview?'+query,headers=yushang_headers),timeout=4)
                    self.assertEqual(err.exception.code,400)
            finally:srv.shutdown();thread.join(2)

    def test_alerts_do_not_promote_model_tickers(self):
        rule='/v1/signals/rules'
        hub.yushang_signal_request(self.db,'POST',rule,'',{'name':'预警','min_imp':1,'min_conf':.6,'direction':'all'})
        item=self.query(q='订单增长，营收与净利润上升 0')['items'][0]
        self.assertEqual(item['verified_tickers'],[])
        with closing(hub.yushang_db(self.db)) as db,db:
            self.assertEqual(hub.yushang_signal_ingest(db,dict(item,direction_confidence=None)),0)
            self.assertEqual(hub.yushang_signal_ingest(db,item),1);self.assertEqual(hub.yushang_signal_ingest(db,item),0)
        hits=hub.yushang_signal_request(self.db,'GET',rule+'/hits','since_minutes=60',None)['hits'];self.assertIsNone(hits[0]['ticker'])

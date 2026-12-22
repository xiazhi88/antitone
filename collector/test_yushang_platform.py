"""Evidence that the control plane config actually drives collection; offline only."""
import json,threading,time,tempfile,unittest
from datetime import datetime,timezone,timedelta
from pathlib import Path
from contextlib import closing
from urllib.parse import urlencode
from unittest.mock import patch
import yushang_collector as hub
from yushang_data_platform import yushang_parse_source,yushang_mapping,YushangMappingError
from yushang_admin import YushangAdmin

class YushangPlatformTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup);self.db=Path(temp.name)/'state.sqlite';hub.yushang_init_db(self.db)
        self.spec={'items_path':'data.rows','title_field':'headline','link_field':'link','published_field':'created','body_field':'body','author_field':'author.name'}
        self.url='https://example.org/finance/feed.json'
        self.row={'headline':'测试：市场信息更新','link':'/story/trial','created':datetime.now(timezone.utc).isoformat(),'body':'<p>本机模拟摘要</p>','author':{'name':'研究组'}}
        self.raw=json.dumps({'data':{'rows':[self.row]}}).encode()
    def new(self):
        server=hub.YushangServer(0,self.db,[]);self.addCleanup(server.server_close);self.addCleanup(server.yushang_stop.set)
        return YushangAdmin(server,hub,start_paused=True)
    def test_json_top_level_nested_timezone(self):
        sample=yushang_parse_source(self.raw,self.url,self.spec)[0]
        self.assertEqual(sample.yushang_body,'本机模拟摘要');self.assertEqual(sample.yushang_author,'研究组');self.assertEqual(sample.yushang_link,'https://example.org/story/trial')
        events=json.dumps([{**self.row,'created':'2026-11-01 09:00:00'}]).encode();spec={**self.spec,'items_path':'$'}
        with self.assertRaises(YushangMappingError):yushang_parse_source(events,self.url,spec)
        self.assertEqual(yushang_parse_source(events,self.url,{**spec,'naive_tz_offset_hours':8})[0].yushang_epoch.hour,1)
        for conflict in ({'script':'x'},{'items_path':'x[2]'},{'link_field':'$'},{'naive_tz_offset_hours':False},{'items_path':'x..y'}):
            with self.assertRaises(ValueError):yushang_mapping({**spec,**conflict})
        self.assertEqual(yushang_parse_source(b'[]',self.url,spec),[])
    def test_pause_preview_save_ingest_and_history(self):
        admin=self.new()
        def action(verb,**fields):return admin.action({'revision':admin.state()['revision'],'action':verb,**fields})
        params={'url':self.url,'adapter':'json','mapping':self.spec,'lang':'zh'}
        with patch('yushang_collector.yushang_fetch_pack',return_value=(self.raw,self.url)) as fetch:
            self.assertEqual(action('probe',**params)['count'],1);self.assertEqual(admin.state()['stats']['total'],0)
            action('source.save',name='测试样例',enabled=True,poll_seconds=600,**params)
            with self.assertRaises(ValueError):admin.export()
            action('pause',paused=False)
            for i in range(120):
                if admin.state()['logs']:break
                time.sleep(.03)
            action('pause',paused=True);self.assertEqual(fetch.call_count,2)
        a=admin.state();self.assertEqual(a['stats']['last24h'],1);self.assertEqual(len(a['stats']['hours']),24);self.assertEqual(sum(x['count'] for x in a['stats']['hours']),1)
        src=a['sources'][0];self.assertEqual(src['lang'],'zh');self.assertEqual(src['ingested_24h'],1);self.assertEqual(src['failures'],0)
        admin.server.yushang_stop.set();time.sleep(.12);copy=self.new();self.assertEqual(copy.state()['sources'][0]['mapping'],self.spec);self.assertTrue(copy.state()['logs'])
        self.assertEqual(copy.state()['sources'][0]['ingested_24h'],1)
    def test_cursor_filters_and_ai_labels(self):
        src=hub.YushangSource('独立来源',self.url,None,'',300,mapping=self.spec,lang='zh')
        payload=json.dumps({'data':{'rows':[{**self.row,'link':f'/entry/{x}'} for x in range(3)]}}).encode()
        with patch('yushang_collector._yushang_fetch',return_value=(payload,self.url)):
            self.assertEqual(hub.yushang_collect(self.db,src)['inserted'],3);self.assertEqual(hub.yushang_collect(self.db,src)['duplicates'],3)
        def query(**args):return hub.yushang_news(self.db,urlencode(args),admin=True)
        first=query(source='独立来源',lang='zh',limit=1);self.assertTrue(first['next_cursor']);self.assertEqual(first['items'][0]['story_count'],3)
        self.assertEqual(len(query(originals='1')['items']),1);self.assertEqual(query(lang='en')['items'],[])
        with self.assertRaises(ValueError):query(source='其他',lang='zh',cursor=first['next_cursor'])
        self.assertEqual(len(query(source='独立来源',lang='zh',cursor=first['next_cursor'])['items']),2)
        with closing(hub.yushang_db(self.db)) as db,db:
            db.execute('INSERT INTO yushang_ai_results VALUES(?,?,?,?)',(first['items'][0]['id'],json.dumps({'sectors':['半导体'],'tickers':['600001']}),1,self.row['created']))
        self.assertEqual(len(query(annotated='yes',sector='半导体',ticker='600001')['items']),1);self.assertEqual(len(query(annotated='no')['items']),2)
        self.assertEqual(self.new().state()['stats']['annotated'],1)
    def test_cli_config_json_replay(self):
        cfg=self.db.with_suffix('.json');self.db.with_suffix('.data').write_bytes(self.raw)
        cfg.write_text(json.dumps({'sources':[{'name':'本机回放','adapter':'json','file':'state.data','base_url':self.url,'mapping':self.spec}]}))
        source=hub.yushang_load_config(cfg)[0];self.assertEqual(hub.yushang_collect(self.db,source)['inserted'],1)

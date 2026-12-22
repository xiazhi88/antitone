"""Evidence-only briefing facts. No live database, config file or public upstream in tests."""
from datetime import date, datetime, timedelta, timezone
import json
import sys
from threading import Event
from unittest import TestCase, mock

import yushang_brief_agent as yushang_agent
import yushang_brief_global as yushang_global
import yushang_brief_tools as yushang_b

_YUSHANG_WALL = datetime(2026, 12, 15, 9, tzinfo=timezone.utc)
_YUSHANG_CUT = datetime(2026, 12, 15, 8, 10, tzinfo=timezone.utc)
_YUSHANG_DOCS = [
    dict(ref='N01', id='alpha', title='半导体企业(688981)扩大产能', excerpt='AI 算力扩产；原文 https://example.com/sz000001 和 example.org',
         source='公共示例', published_at='2026-12-15T06:10:00Z', url='https://private.example/only-in-manifest'),
    dict(ref='N02', id='beta', title='能源新闻没有证券代码', excerpt='汽油定价。另一段 SZ000001',
         source='公共示例2', published_at='2026-12-15T03:00:00Z'),
    dict(ref='N03', id='future', title='半导体公司 600036.SH 未发布', excerpt='不应作为证据',
         source='未来示例', published_at='2026-12-15T08:10:01Z'),
    dict(ref='N04', id='unknown', title='半导体公司 600519.SH 无时区', excerpt='',
         source='非法时间', published_at='2026-12-15T08:00:00'),
    dict(ref='N05', id='unrelated', title='货币政策不是个股', excerpt='新闻中出现流水号 600999，URL https://example.com/sh601857',
         source='公共示例3', published_at='2026-12-15T07:00:00Z', tickers=['sh601857']),
]


def _yushang_quote(yushang_symbol, yushang_match, yushang_stamp, yushang_px='99'):
    yushang_parts = [''] * 35
    for yushang_i, yushang_val in {2: yushang_match, 3: yushang_px, 4: '100', 30: yushang_stamp}.items():
        yushang_parts[yushang_i] = yushang_val
    return 'v_' + yushang_symbol + '="' + '~'.join(yushang_parts) + '";'


def _yushang_finrow(yushang_period='2026-09-30', yushang_notice='2026-10-31', yushang_version='2026-10-31', yushang_rev=10):
    return dict(SECUCODE='688981.SH', REPORT_DATE=yushang_period + ' 00:00:00',
        REPORT_TYPE={'09-30':'三季报', '06-30':'中报', '03-31':'一季报'}[yushang_period[5:]],
        NOTICE_DATE=yushang_notice, UPDATE_DATE=yushang_version, TOTALOPERATEREVE=yushang_rev, PARENTNETPROFIT=0,
        ROEJQ=2.3, XSMLL='NaN')


class YushangBriefToolsTests(TestCase):
    def setUp(self):
        self.yushang_stop = Event()
        self.yushang_close_original = yushang_b._yushang_close_archive
        for yushang_patch in (mock.patch.object(yushang_b, '_yushang_now', return_value=_YUSHANG_WALL),
                mock.patch.object(yushang_b.yushang_mkt, '_yushang_transfer', side_effect=AssertionError('no HTTP')),
                mock.patch.object(yushang_b.yushang_cal, 'yushang_calendar_request', side_effect=AssertionError('no private calendar')),
                mock.patch.object(yushang_b.yushang_cal, 'yushang_local', side_effect=AssertionError('no private file')),
                mock.patch.object(yushang_b.yushang_cal, 'yushang_fetch', side_effect=AssertionError('no HTTP')),
                mock.patch.object(yushang_b.yushang_cal.YUSHANG_OPENER, 'open', side_effect=AssertionError('no HTTP')),
                mock.patch.object(yushang_global, '_yushang_sina_get', side_effect=AssertionError('no HTTP')),
                mock.patch.object(yushang_b, '_yushang_close_archive', side_effect=AssertionError('no real database'))):
            yushang_patch.start()
            self.addCleanup(yushang_patch.stop)

    def yushang_tools(self, yushang_kind='postmarket', yushang_cutoff=_YUSHANG_CUT):
        return yushang_b.yushang_brief_tools('/never/a/real/database', yushang_kind, yushang_cutoff, _YUSHANG_DOCS, self.yushang_stop)

    def test_yushang_catalog_and_arguments(self):
        yushang_tools = self.yushang_tools()
        yushang_catalog = yushang_tools.catalog()
        self.assertEqual(len(yushang_catalog), 12)
        self.assertTrue(all(set(yushang_d) == {'name', 'args', 'description'} and not yushang_d['args']['additionalProperties']
                           for yushang_d in yushang_catalog))
        yushang_catalog[0]['args'].clear()
        self.assertTrue(yushang_tools.catalog()[0]['args'])
        for yushang_name, yushang_args in (('search_news', {}), ('market_board', {'codes': ['https://example.org']}),
                ('market_board', {'codes':['usNVDA']}),
                ('market_board', {'url': 'https://example.org'}), ('public_calendar', {'file': '/home/a'}),
                ('stock_check', {'code': '600036'}), ('stock_check', {'code': 'sh600999'}), ('stock_check', {'code': 'sh601857'}),
                ('stock_check', {'code': 'sz688981'}), ('stock_check', {'code': {'ticker': '688981'}}),
                ('stock_history', {'code': '688981', 'fields': ['adjusted'] }), ('stock_financials', {'code': '688981', 'fields': ['*']}),
                ('evidence_timeline', {'refs': ['N03']}), ('get_theme_news', {'theme':'s.energy'}),
                ('get_sector_leaders', {'sector':'t.ai'}), ('market_board', {'codes': [None]}), ('market_board', [])):
            with self.subTest(yushang_name=yushang_name, yushang_args=yushang_args), self.assertRaises(ValueError):
                yushang_tools.run(yushang_name, yushang_args)
        with self.assertRaises(ValueError):
            self.yushang_tools(yushang_cutoff=datetime(2026, 12, 15))
        self.assertFalse(yushang_tools.yushang_sources)

    def test_yushang_events_candidates_and_themes_only_manifest(self):
        yushang_tools = self.yushang_tools()
        yushang_theme = yushang_tools.run('get_theme_news', {'theme':'t.ai'})
        yushang_time = yushang_tools.run('evidence_timeline', {'group':'t.ai'})
        self.assertEqual(yushang_theme, yushang_time)
        self.assertEqual([yushang_fact['body']['ref'] for yushang_fact in yushang_time], ['N01'])
        self.assertEqual(yushang_time[0]['body']['tickers'], ['sh688981'])
        self.assertNotRegex(json.dumps(yushang_time), r'https|example|N03|N04')
        self.assertEqual(yushang_tools.run('get_sector_leaders', {'sector':'s.semiconductor'})[0]['body']['candidates'],
                         [{'code':'sh688981','refs':['N01']}])
        self.assertEqual(yushang_tools.run('get_sector_leaders', {'sector':'s.energy'})[0]['body']['status'], 'unavailable')
        self.assertEqual([yushang_row['body']['ref'] for yushang_row in yushang_tools.run('evidence_timeline', {})], ['N02','N01','N05'])
        yushang_groups = yushang_tools.run('evidence_groups', {})
        self.assertTrue(yushang_groups and len({yushang_row['id'] for yushang_row in yushang_groups}) == len(yushang_groups))
        self.assertFalse(yushang_tools.yushang_sources)

    def test_yushang_initial_uses_cutoff_and_does_not_expand_news(self):
        yushang_tools = self.yushang_tools()
        yushang_snapshot = dict(trade_date='2026-12-15', collected_at='2026-12-15T08:01:00Z', basis='post_close', status='partial',
            breadth=dict(adv=2, dec=0, flat=0, total=2, source='公共宽度', scope='仅样本', as_of='2026-12-15T07:00:00Z'),
            zt=dict(total=2, scope='同样本', source='公共涨停池', as_of=None, leaders=[dict(code='600519', name='不在新闻', lbc=2),
                  dict(code='688981', name='公开行情名称', lbc=2)]),
            zb=dict(total=0, scope='同样本', source='公共涨停池', as_of='2026-12-15T07:00:00Z'), zb_rate=0,
            indices=[dict(name='假数据', code='sh000001', price=123, pct=0, source='行情', as_of='2026-12-15T08:02:00Z')])
        yushang_b._yushang_close_archive.side_effect = None
        yushang_b._yushang_close_archive.return_value = yushang_snapshot
        with mock.patch.object(yushang_b, 'yushang_global_board', autospec=True, return_value={}) as yushang_board, \
             mock.patch.object(yushang_b, 'yushang_global_macro', autospec=True, return_value={}):
            yushang_initial = yushang_tools.initial()
            self.assertEqual(yushang_initial, yushang_tools.initial())
            self.assertEqual(yushang_board.call_count, 1)
            self.assertEqual(yushang_board.call_args.args[2], 'postmarket')
            self.assertNotIn('假数据', str(yushang_initial))
            self.assertNotIn('不在新闻', str(yushang_initial))
            self.assertNotIn('N02', str(yushang_initial))
            self.assertNotIn('2026-12-15T08:01:00Z', str(yushang_initial))
            self.assertEqual(yushang_tools.run('market_breadth', {})[0], yushang_initial[0])
            yushang_pool = next(yushang_fact for yushang_fact in yushang_initial if 'zt' in yushang_fact['body'])
            self.assertIsNone(yushang_pool['as_of'])
            self.assertEqual(yushang_pool['body']['zt']['leaders'][0]['code'], 'sh688981')
            self.assertEqual(next(yushang_fact['body']['zb_rate'] for yushang_fact in yushang_initial if 'zb_rate' in yushang_fact['body']), 0)
        yushang_b._yushang_close_archive.assert_called_once_with('/never/a/real/database', date(2026,12,15), _YUSHANG_CUT)
        yushang_b._yushang_close_archive.reset_mock()
        yushang_b._yushang_close_archive.return_value = dict(yushang_snapshot, collected_at='2026-12-15T08:10:01Z')
        self.assertEqual(self.yushang_tools().run('market_close', {})[0]['body']['status'], 'unavailable')
        yushang_b._yushang_close_archive.reset_mock()
        self.yushang_tools('premarket').run('market_close', {})
        self.assertNotIn(date(2026,12,15), [yushang_call.args[1] for yushang_call in yushang_b._yushang_close_archive.call_args_list])

    def test_yushang_close_adapter_passes_keyword_cutoff(self):
        yushang_mock = mock.Mock()
        with mock.patch.dict(sys.modules, {'yushang_close': yushang_mock}):
            self.yushang_close_original('fixture-db', date(2026,12,15), _YUSHANG_CUT)
        yushang_mock.yushang_close_request.assert_called_once_with('fixture-db', 'date=2026-12-15', yushang_cutoff=_YUSHANG_CUT)

    def test_yushang_scope_and_shared_cache(self):
        yushang_tools = self.yushang_tools()
        yushang_raw = {'sh688981':{'price':100,'prev_close':99,'name':'公开证券名 example.org','quote_time':'2026-12-15T07:01:00Z'}}
        with mock.patch.object(yushang_b.yushang_mkt, '_yushang_quotes', return_value=yushang_raw) as yushang_get:
            yushang_first = yushang_tools.run('stock_check', {'code':'688981.SH'})
            yushang_first[0]['body']['price'] = 999
            yushang_fact = yushang_tools.run('stock_check', {'code':'sh688981'})[0]
            self.assertEqual(yushang_fact['body']['price'], 100)
            self.assertEqual(yushang_fact['body']['name'], '公开证券名')
            self.assertEqual(yushang_fact['body']['evidence_refs'], ['N01'])
            self.assertEqual(yushang_get.call_count, 1)
            yushang_raw['sh688981']['quote_time'] = '2026-12-15T08:11:00Z'
            self.assertEqual(self.yushang_tools().run('stock_check', {'code':'688981'})[0]['body']['status'], 'unavailable')

    def test_yushang_history_fields_time_and_finance_versions(self):
        yushang_t = self.yushang_tools()
        yushang_bars = {'code':0,'data':{'sh688981':{'day':[[f'2026-12-{yushang_d}',9,10,11,8,123] for yushang_d in (11,12,14,15,16)]}}}
        with mock.patch.object(yushang_b.yushang_mkt, '_yushang_json', return_value=yushang_bars) as yushang_json:
            yushang_1 = yushang_t.run('stock_history', {'code':'sh688981','fields':['close']})
            yushang_2 = yushang_t.run('stock_history', {'code':'688981','fields':['open','close']})
            self.assertEqual([yushang_fact['body']['trade_date'] for yushang_fact in yushang_1], ['2026-12-11','2026-12-14'])
            self.assertEqual([yushang_fact['id'] for yushang_fact in yushang_1], [yushang_fact['id'] for yushang_fact in yushang_2])
            self.assertNotIn('open', yushang_1[0]['body'])
            self.assertIn('open', yushang_2[0]['body'])
            self.assertEqual(yushang_json.call_count, 1)
            self.assertNotIn('qfq', yushang_json.call_args.args[0])
        yushang_raw = [_yushang_finrow(), _yushang_finrow(yushang_version='2026-12-16', yushang_rev=999),
            _yushang_finrow('2026-06-30', '2026-09-01', '2026-09-02'), _yushang_finrow('2026-03-31', '2026-12-15', '2026-12-15')]
        with mock.patch.object(yushang_b, '_yushang_financial_rows', return_value=yushang_raw):
            yushang_fact = yushang_t.run('stock_financials', {'code':'688981','fields':['net_profit']})[0]
            self.assertEqual(yushang_fact['body']['net_profit'], 0)
            self.assertEqual(yushang_fact['body']['period_end'], '2026-06-30')
            self.assertNotIn('revenue', yushang_fact['body'])
            self.assertIsNone(yushang_fact['as_of'])

    def test_yushang_company_static_dates_only_and_future_listing(self):
        yushang_profile = dict(secucode='688981.SH', founded_date='1999-01-01', listing_date='2020-07-16',
                               website='https://example.org', org_name='可能晚于截止的当前名称')
        with mock.patch.object(yushang_b.yushang_mkt, '_yushang_profile', return_value=yushang_profile):
            yushang_fact = self.yushang_tools().run('stock_company', {'code':'688981'})[0]
            self.assertEqual(yushang_fact['body']['listing_date'], '2020-07-16')
            self.assertEqual(yushang_fact['body']['founded_date'], '1999-01-01')
            self.assertNotRegex(str(yushang_fact), r'example\.org|可能晚于截止')
            yushang_profile['listing_date'] = '2026-12-16'
            self.assertEqual(self.yushang_tools().run('stock_company', {'code':'688981'})[0]['body']['status'], 'unavailable')

    def test_yushang_calendar_has_future_preview_only(self):
        yushang_date = '2026-12-16T10:00:00+08:00'
        yushang_nbs = dict(title='发布日程', scheduled_at=yushang_date, importance=4, status='scheduled', currency='CNY',
                            source_name='公开样例', actual_value=42, forecast_value=3, source_url='https://example.org')
        with mock.patch.object(yushang_b, '_yushang_now', return_value=_YUSHANG_CUT + timedelta(seconds=8)), \
             mock.patch.object(yushang_b.yushang_cal, 'yushang_fetch', return_value=b'<meta name="PubDate" content="2025/12/25 09:30">'), \
             mock.patch.object(yushang_b.yushang_cal, 'yushang_nbs_urls', return_value={2026:'https://www.stats.gov.cn/xxgk/sjfb/fbrcb/202512/t20251224_1962137.html'}), \
             mock.patch.object(yushang_b.yushang_cal, 'yushang_nbs_events', return_value=([yushang_nbs],0)), \
             mock.patch.object(yushang_b, '_yushang_global_preview', return_value=[dict(yushang_nbs, status='released'), dict(yushang_nbs, scheduled_at='2026-12-15T08:00:00+08:00')]):
            yushang_rows = self.yushang_tools().run('public_calendar', {})
            self.assertEqual(len(yushang_rows), 2)
            self.assertEqual(yushang_rows[0]['body']['scheduled_at'], '2026-12-16T02:00:00Z')
            self.assertIsNone(yushang_rows[0]['as_of'])
            self.assertNotRegex(str(yushang_rows), r'actual_value|forecast_value|example\.org')

    def test_yushang_calendar_rejects_late_versions_from_source(self):
        for yushang_version in ('Tue, 15 Dec 2026 08:11:00 GMT', ''):
            yushang_resp = mock.MagicMock(status=200, headers={'Last-Modified': yushang_version})
            with mock.patch.object(yushang_b.yushang_cal.YUSHANG_OPENER, 'open') as yushang_open:
                yushang_open.return_value.__enter__.return_value = yushang_resp
                self.assertEqual(yushang_b._yushang_global_preview(_YUSHANG_CUT, float('inf')), [])
                yushang_resp.read1.assert_not_called()

    def test_yushang_stop_deadline_byte_budget_and_cache(self):
        with mock.patch.object(yushang_b.time, 'monotonic', return_value=1000) as yushang_time, \
             mock.patch.object(yushang_b, '_YUSHANG_CACHE_BYTES', 1000):
            yushang_tools = self.yushang_tools()
            self.assertEqual(yushang_tools.yushang_end, 1480)
            yushang_first = yushang_tools.run('evidence_timeline', {'refs':['N01']})
            self.assertTrue(yushang_first)
            self.assertEqual(yushang_first, yushang_tools.run('evidence_timeline', {'refs':['N01','N01']}))
            yushang_tools.run('evidence_timeline', {'refs':['N02']})
            yushang_tools.run('evidence_timeline', {'refs':['N05']})
            self.assertNotIn(('evidence_timeline', ('refs', ('N01',))), yushang_tools.yushang_requests)
            self.assertEqual(yushang_first, yushang_tools.run('evidence_timeline', {'refs':['N01']}))
            self.assertLessEqual(yushang_tools.yushang_cache_bytes, 1000)
            with mock.patch.object(yushang_b, '_YUSHANG_MAX_TOTAL', 1):
                self.assertEqual(yushang_tools.run('evidence_groups', {}), [])
            yushang_time.return_value = 1479
            self.assertEqual(yushang_first, yushang_tools.run('evidence_timeline', {'refs':['N01']}))
            self.assertTrue(yushang_tools.yushang_lock.acquire(blocking=False))
            try:
                self.assertEqual(yushang_tools.run('evidence_timeline', {'refs':['N01']}), [])
            finally:
                yushang_tools.yushang_lock.release()
            yushang_time.return_value = 1480
            self.assertEqual(yushang_tools.run('evidence_timeline', {'refs':['N01']}), [])
        self.yushang_stop.set()
        self.assertEqual(yushang_tools.initial(), [])
        self.assertFalse(yushang_tools.yushang_sources)

    def test_yushang_real_agent_ingests_initial_then_more_than_sixteen_progressing_turns(self):
        yushang_docs = [dict(ref=f'N{yushang_i:02d}', id=f'test{yushang_i}', title=f'授权报道样本{yushang_i}', excerpt='',
                             source='公开示例', url=f'https://fixture.example/news/{yushang_i}',
                             published_at='2026-12-15T07:00:00Z') for yushang_i in range(1,25)]
        yushang_t = yushang_b.yushang_brief_tools('no-db', 'postmarket', _YUSHANG_CUT, yushang_docs, self.yushang_stop)
        yushang_real = yushang_agent.YushangBriefAgent('postmarket', _YUSHANG_CUT, yushang_docs, self.yushang_stop, yushang_t, '')
        yushang_b._yushang_close_archive.side_effect = None
        yushang_b._yushang_close_archive.return_value = dict(trade_date='2026-12-15', collected_at='2026-12-15T08:01:00Z',
            basis='post_close', status='partial', indices=[dict(name='上证指数', code='sh000001', price=3000, pct=0.3,
            source='公共指数', as_of='2026-12-15T07:00:00Z')], breadth=dict(adv=2,dec=1,flat=0,total=3,scope='沪深样本',
            source='公共宽度',as_of='2026-12-15T07:00:00Z'), amount=150000000, amount_scope='沪深样本', amount_source='公共行情',
            sector_basis='etf', sectors=[dict(name='行业代理示例', code='fund', source='公共ETF', pct=0.5,
            as_of='2026-12-15T07:00:00Z', proxy='510300')],
            zt=dict(total=1, source='公共涨停池', scope='沪深样本', as_of=None),
            zb=dict(total=0, source='公共涨停池', scope='沪深样本', as_of=None), zb_rate=0, issues=['缺跌停池'])
        yushang_quotes = {'us.INX': (_YUSHANG_CUT - timedelta(hours=12),
            dict(code='us.INX', name='标普500指数', price=6000, pct=0.2, market='美股', basis='盘后来源快照'))}
        yushang_macros = {'fx_susdcnh': (_YUSHANG_CUT-timedelta(minutes=1),
            dict(code='fx_susdcnh', name='美元兑离岸人民币', unit='CNH/USD', price=7.2, pct=0.5, basis='时点快照'))}
        yushang_turns = []

        def yushang_respond(yushang_system, yushang_context, yushang_validate, yushang_deadline):
            yushang_payload = json.loads(yushang_context)
            yushang_n = len(yushang_turns)
            if not yushang_n:
                yushang_initial_facts = yushang_payload['facts']
                self.assertEqual(yushang_initial_facts[0]['label'], '市场宽度')
                self.assertNotIn('ref', yushang_initial_facts[0]['body'])
                yushang_expected = {'上证指数': (('code',), 'sh000001'), '市场宽度': (('total',), 3),
                    '盘后成交额': (('amount',), 150000000), '盘后涨停': (('zt', 'total'), 1), '盘后炸板': (('zb', 'total'), 0),
                    '盘后炸板率': (('zb_rate',), 0), '盘后行业 ETF 代理样本': (('sector_basis',), 'etf'),
                    '标普500指数': (('price',), 6000), '美元兑离岸人民币': (('price',), 7.2)}
                for yushang_label, (yushang_keys, yushang_value) in yushang_expected.items():
                    yushang_fact = next(yushang_row for yushang_row in yushang_initial_facts if yushang_row['label']==yushang_label)
                    yushang_observation = yushang_fact['body']
                    for yushang_key in yushang_keys:
                        yushang_observation = yushang_observation[yushang_key]
                    self.assertEqual(yushang_observation, yushang_value, yushang_label)
                    self.assertNotEqual(yushang_fact['body'].get('status'), 'unavailable', yushang_label)
                self.assertEqual(next(v['body']['zb_rate'] for v in yushang_initial_facts if v['label'] == '盘后炸板率'), 0)
                self.assertEqual(next(v['body']['sector_basis'] for v in yushang_initial_facts
                    if v['label'] == '盘后行业 ETF 代理样本'), 'etf')
                yushang_gaps = {yushang_row['label'] for yushang_row in yushang_initial_facts if yushang_row['body'].get('status') == 'unavailable'}
                self.assertFalse({'深证成指', '创业板指', '恒生指数', '美元指数', 'WTI原油期货', 'COMEX黄金期货'} - yushang_gaps,
                                 yushang_gaps)
            elif yushang_n <= 21:
                self.assertIn(f'N{yushang_n:02d}', {yushang_row['body'].get('ref') for yushang_row in yushang_payload['facts']})
            yushang_turns.append(yushang_n)
            if yushang_n == 22:
                self.assertIn('final-only', yushang_system)
                self.assertEqual(yushang_payload['catalog'], [])
                return yushang_validate(json.dumps({'final': {
                    'transmission':[dict(text='若新增需求延续，交付节奏可能加快。', refs=['N01'])],
                    'structure':[dict(text='仅凭市场参与面尚难判断持续性。', refs=['M01'])],
                    'counter':[dict(text='另一种解释是阶段性补库。', refs=['N02'])],
                    'watch':[dict(text='核对库存与订单能否同步改善。', refs=['N03'])]}})), True
            yushang_ref = f'N{min(yushang_n + 1, 21):02d}'
            return yushang_validate(json.dumps({'tool': {'name':'evidence_timeline','args': {'refs':[yushang_ref]}}})), True

        with mock.patch.object(yushang_b, 'yushang_global_board', autospec=True, return_value=yushang_quotes), \
             mock.patch.object(yushang_b, 'yushang_global_macro', autospec=True, return_value=yushang_macros):
            yushang_report, _ = yushang_real.run(yushang_respond)
        self.assertEqual(len(yushang_turns), 23)
        self.assertNotRegex(yushang_report, r'## (?:分析缺口|行情证据)|news:|\b[MN][0-9]{2,8}\b')
        self.assertIn('核对库存与订单能否同步改善。', yushang_report)
        self.assertIn('仅凭市场参与面尚难判断持续性。', yushang_report)
        self.assertNotRegex(yushang_report, '基础版|增强版|深度版|缺跌停池|公共宽度|6000')
        self.assertEqual(yushang_real.yushang_diagnostic, '')

    def test_yushang_evidence_allows_only_explicit_us_equities(self):
        yushang_news = [dict(_YUSHANG_DOCS[0], title='英伟达 (NVDA)；链接 https://example.org/$TSLA')]
        yushang_t = yushang_b.yushang_brief_tools('no-db', 'postmarket', _YUSHANG_CUT, yushang_news, self.yushang_stop)
        yushang_codes = yushang_t.catalog()[0]['args']['properties']['codes']['items']['enum']
        self.assertIn('usNVDA', yushang_codes)
        self.assertNotIn('usTSLA', yushang_codes)
        with mock.patch.object(yushang_b, 'yushang_global_board', return_value={'usNVDA': (_YUSHANG_CUT, {'code':'usNVDA'})}) as yushang_get:
            self.assertEqual(yushang_t.run('market_board', {'codes':['usNVDA']})[0]['body']['evidence_refs'], ['N01'])
            self.assertEqual(yushang_get.call_args.kwargs['yushang_us_equities'], ('usNVDA',))

    def test_yushang_board_ignores_future_and_different_session(self):
        yushang_payload = '\n'.join((_yushang_quote('us.INX','.INX','2026-12-14 16:53:00'),
            _yushang_quote('us.DJI','.DJI','2026-12-14 15:59:00'), _yushang_quote('hkHSI','HSI','2026/12/15 16:15:00'),
            _yushang_quote('sh000001','000001','20261214150455'), _yushang_quote('usNVDA','NVDA.OQ','2026-12-14 16:00:01'),
            _yushang_quote('usAAPL','AAPL.OQ','2026-12-14 16:01:00','nan')))
        self.assertEqual(set(yushang_global._yushang_parse_board(yushang_payload, _YUSHANG_CUT, _YUSHANG_WALL, 'postmarket')),
                         {'us.INX','usNVDA','sh000001'})
        yushang_result = yushang_global._yushang_parse_board(yushang_payload + '\n' + _yushang_quote('us.INX','.INX','2026-12-14 16:53:00','91'),
                                                            _YUSHANG_CUT, _YUSHANG_WALL, 'postmarket')
        self.assertNotIn('us.INX', yushang_result)

    def test_yushang_us_post_close_fallback_without_zoneinfo(self):
        with mock.patch.object(yushang_global, '_yushang_quote_time', return_value=None):
            self.assertEqual(yushang_global._yushang_board_stamp('2026-07-06 16:00:00','us.DJI').isoformat(), '2026-07-06T16:00:00-04:00')
            self.assertEqual(yushang_global._yushang_board_stamp('2026-12-14 16:00:00','us.DJI').isoformat(), '2026-12-14T16:00:00-05:00')
            self.assertIsNone(yushang_global._yushang_board_stamp('2026-12-14 01:00:00','us.DJI'))

    def test_yushang_sina_timestamps_are_not_collection(self):
        yushang_fixture = ('var hq_str_DINIW="16:07:00,105,105,105,3,100,105,105,105,美元,2026-12-15";\n'
            'var hq_str_hf_CL="75,,75,75,75,75,16:09:00,80,77,0,8,11,2026-12-15,原油";\n'
            'var hq_str_hf_GC="75,,75,75,75,75,16:11:00,80,77,0,8,11,2026-12-15,未来";\n'
            'var hq_str_fx_susdcnh="16:09:00,6,6,6,6,6,6,6,6,外汇,0,0,0,,6,6,,2026-12-15";')
        yushang_result = yushang_global._yushang_parse_sina(yushang_fixture, _YUSHANG_CUT, _YUSHANG_WALL)
        self.assertEqual(set(yushang_result), {'DINIW', 'hf_CL', 'fx_susdcnh'})
        self.assertEqual(yushang_result['DINIW'][0].astimezone(timezone.utc).isoformat(), '2026-12-15T08:07:00+00:00')
        self.assertEqual(yushang_result['hf_CL'][1]['pct'], -6.25)

"""Single publication, bounded timeout retries, accounting and all-input grants. No network."""
import unittest
from datetime import timedelta
from unittest.mock import patch

import test_yushang_briefing as yushang_fixture
import test_yushang_shared_brief as yushang_scope
import yushang_briefing as yushang_brief


class YushangDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.host = yushang_fixture.YushangBriefingTest()
        self.addCleanup(self.host.doCleanups)
        self.host.setUp()
        self.host._yushang_bind(self.host._yushang_model())
        self.factory, self.tools = self.host._yushang_deep()
        self.app = self.host.yushang_app
        self.sql = self.host._yushang_sql
        self.call = self.host.yushang_transport
        self.host._yushang_set_time(7, 40)

    def news(self):
        self.host._yushang_news(yushang_title='机床企业披露新增设备交付订单')
        self.host._yushang_news('second', '2026-12-12T21:48:00Z', yushang_title='统计部门发布消费品零售数据')

    def pick(self):
        return self.app.state()['items'][0]

    def set_wait(self):
        return patch.object(yushang_brief, '_YUSHANG_TIMEOUT_DELAYS', (0,) * 5)

    def claim(self):
        self.news()
        when = self.host.yushang_at
        status, work = self.app._yushang_claim('premarket', when, when, yushang_auto=False)
        self.assertEqual(status, 'running')
        self.assertNotIn('quality',self.pick())
        self.assertNotIn('enhancing',self.pick())
        self.assertFalse(self.pick()['retryable'])
        self.assertIsNone(self.host._yushang_get())
        self.assertFalse(self.host._yushang_generate()['queued'])
        self.call.assert_not_called()
        return work

    def test_yushang_single_publication_authorizes_all_inputs(self):
        work = self.claim()
        self.tools.initial.assert_not_called()
        scope = yushang_scope.YushangFakeShared(self.host.yushang_db, lambda: self.host.yushang_at, ['article-1','second'])
        def get():
            return yushang_brief.yushang_briefing_request(self.host.yushang_db, '/v1/briefing', '', yushang_shared=scope)
        self.assertIsNone(get())
        self.sql("UPDATE yushang_briefings SET text='UNFINISHED',generated_at=cutoff_at WHERE status='running'")
        self.assertIsNone(self.host._yushang_get())
        scope.yushang_ids.remove('second')
        self.call.side_effect = self.host._yushang_deep_reply
        self.app._yushang_run(*work)
        self.assertIsNone(get())
        self.assertEqual(self.pick()['status'],'success')
        self.assertIsNone(self.pick()['error'])
        self.assertFalse(self.pick()['retryable'])
        scope.yushang_ids.add('second')
        self.assertEqual(get(), self.host._yushang_get())
        self.assertNotIn('UNFINISHED', get()['text'])
        self.assertTrue(get()['text'].endswith(yushang_fixture._YUSHANG_MARKDOWN))
        yushang_evidence = {v['id']: v for v in self.pick()['evidence']}
        self.assertEqual(set(yushang_evidence), {'article-1', 'second'})
        self.assertEqual(yushang_evidence['article-1'], {
            'id': 'article-1', 'title': '机床企业披露新增设备交付订单', 'source': '某公开新闻源',
            'url': yushang_fixture._YUSHANG_URL, 'published_at': '2026-12-13T06:00:00+08:00'})
        self.assertEqual(yushang_evidence['second']['title'], '统计部门发布消费品零售数据')
        self.assertEqual(self.call.call_count, 1)
        self.assertEqual(len(self.host._yushang_get(yushang_history=True)['items']), 1)
        scope.yushang_ids.remove('second')
        self.assertIsNone(get())

    def test_yushang_interruption_not_resumed_or_published(self):
        work = self.claim()
        self.sql('UPDATE yushang_briefings SET yushang_paid=1')
        self.host.yushang_at += timedelta(minutes=11)
        restarted = self.host._yushang_app(yushang_deep=True)
        restarted._yushang_tick(self.host.yushang_at, self.host.yushang_at)
        self.assertEqual(self.pick()['status'],'interrupted')
        self.assertIsNone(self.host._yushang_get())
        self.assertFalse(self.host._yushang_generate()['queued'])
        self.app._yushang_run(*work)
        self.call.assert_not_called()
        self.assertIsNone(self.host._yushang_get())

    def test_yushang_exactly_five_retries_same_turn_and_single_publication(self):
        self.news()
        self.assertEqual(len(yushang_brief._YUSHANG_TIMEOUT_DELAYS),5)
        def answer(ep,body):
            if self.call.call_count <= 5:
                raise ValueError('模型请求超时。')
            return self.host._yushang_deep_reply(ep,body)
        self.call.side_effect = answer
        waits=[]
        def wait(seconds):
            waits.append(seconds)
            self.assertEqual(self.host.yushang_ai.state()['scheduler']['active'],0)
            self.assertIsNone(self.host._yushang_get())
            self.assertEqual(self.pick()['status'],'running')
            self.assertFalse(self.host._yushang_generate()['queued'])
            return False
        with patch.object(self.host.yushang_stop,'wait',side_effect=wait):
            self.host._yushang_generate()
        self.assertEqual(waits, list(yushang_brief._YUSHANG_TIMEOUT_DELAYS))
        self.assertEqual(self.call.call_count,6)
        self.assertEqual(len({r.args[0].yushang_id for r in self.call.call_args_list}),1)
        self.assertTrue(all(r.args[1]==self.call.call_args.args[1] for r in self.call.call_args_list))
        self.assertEqual(self.sql('SELECT status,yushang_attempt,yushang_paid FROM yushang_briefings'),[('success',1,1)])
        self.assertFalse(self.pick()['retry_history'])
        self.assertEqual([v['status'] for v in self.host.yushang_ai.state()['logs']], ['success']+['failed']*5)
        self.assertEqual(self.host.yushang_ai.state()['today_calls'],6)
        self.assertIn('补库', self.host._yushang_get()['text'])
        self.assertEqual(self.tools.initial.call_count,1)

    def test_yushang_timeout_retries_are_shared_by_all_turns(self):
        self.news()
        def answer(ep,body):
            if self.call.call_count == 3:
                return self.host._yushang_deep_reply(ep,body,{'tool': {'name':'evidence_timeline','args':{}}})
            raise ValueError('模型请求超时。')
        self.call.side_effect = answer
        with self.set_wait():self.host._yushang_generate()
        self.assertEqual(self.call.call_count,7)  # two distinct turns, five additional attempts total
        self.tools.run.assert_called_once_with('evidence_timeline',{})
        self.assertEqual(self.pick()['status'],'failed')
        self.assertIn('5 次',self.pick()['error'])
        self.assertIsNone(self.host._yushang_get())
        self.assertTrue(self.pick()['retryable'])
        self.assertFalse(self.host._yushang_generate()['queued'])
        self.assertEqual(self.sql('SELECT * FROM yushang_briefing_inputs'),[])

    def test_yushang_insufficient_credit_stops_even_with_retries_remaining(self):
        self.news()
        self.call.side_effect = [ValueError('模型请求超时。'),ValueError('模型请求失败（HTTP 402）。')]
        with self.set_wait():self.host._yushang_generate()
        self.assertEqual(self.call.call_count,2)
        self.assertEqual(self.pick()['status'],'failed')
        self.assertIn('余额',self.pick()['error'])
        self.assertIsNone(self.host._yushang_get())
        self.assertFalse(self.host._yushang_generate()['queued'])

    def test_yushang_no_second_call_when_logging_failed_after_timeout(self):
        import sqlite3
        self.news()
        self.call.side_effect = ValueError('模型请求超时。')
        with self.set_wait(),patch.object(self.host.yushang_ai,'_yushang_log_finish',side_effect=sqlite3.OperationalError('private')):
            self.host._yushang_generate()
        self.assertEqual(self.call.call_count,1)
        self.assertIn('日志',self.pick()['error'])
        self.assertEqual(self.host.yushang_ai.state()['scheduler']['active'],0)
        self.assertIsNone(self.host._yushang_get())

    def test_yushang_abort_during_backoff(self):
        self.news()
        self.call.side_effect = ValueError('模型请求超时。')
        def wait(seconds):
            self.app.yushang_draining=True
            return False
        with patch.object(self.host.yushang_stop,'wait',side_effect=wait):self.host._yushang_generate()
        self.assertEqual(self.call.call_count,1)
        self.assertIn('停止',self.pick()['error'])
        self.assertIsNone(self.host._yushang_get())

    def test_yushang_bad_adapter_never_creates_a_fake_report(self):
        work = self.claim()
        with patch.object(self.host.yushang_ai,'yushang_briefing_once',side_effect=ArithmeticError('DO_NOT_RELEASE')):
            self.app._yushang_run(*work)
        self.assertEqual(self.pick()['status'],'failed')
        self.assertIsNone(self.host._yushang_get())
        self.assertNotIn('DO_NOT_RELEASE',str(self.pick()))

    def test_yushang_only_market_or_no_input_does_not_invent_report(self):
        self.host._yushang_set_time(16,10,15)
        with patch('yushang_brief_tools._yushang_close_archive') as archive:
            for kind in ('premarket','postmarket'):
                self.assertEqual(self.host._yushang_generate(kind)['status'],'skipped')
                self.assertIsNone(self.host._yushang_get('type='+kind))
            archive.assert_not_called()
        self.assertFalse(self.pick()['retryable'])
        self.assertEqual(self.sql('select count(*) from yushang_briefing_inputs'),[(0,)])
        self.call.assert_not_called()

    def test_yushang_last_write_failure_never_reissues_model_call(self):
        work = self.claim()
        self.sql("CREATE TRIGGER yushang_block BEFORE INSERT ON yushang_briefing_inputs BEGIN SELECT RAISE(ABORT,'write'); END")
        self.call.side_effect = self.host._yushang_deep_reply
        with self.assertLogs('yushang_briefing',level='WARNING'):self.app._yushang_run(*work)
        self.assertEqual(self.call.call_count,1)
        self.assertIsNone(self.host._yushang_get())
        self.assertFalse(self.host._yushang_generate()['queued'])
        self.assertEqual(self.pick()['status'],'running')

    def test_yushang_close_comparison_requires_complete_matching_timestamps_sources_and_units(self):
        self.host._yushang_set_time(16, 10, 16)
        def view(day, adv, amount):
            return dict(status='partial',basis='post_close',trade_date=day,collected_at=day+'T08:01:00Z',
                        breadth=dict(adv=adv,dec=90-adv,flat=10,total=100,as_of=day+'T07:00:00Z',source='甲',scope='沪深样本'),
                        amount=amount,amount_scope='沪深合计',amount_source='同源')
        cur,prev=view('2026-12-16',27,104),view('2026-12-15',39,100)
        def compare(*rows):
            with patch('yushang_close.yushang_close_request',side_effect=rows) as fetch:
                result=yushang_brief._yushang_compare_close(self.host.yushang_db, self.host.yushang_at)
                self.assertTrue(all(v.kwargs['yushang_cutoff']==self.host.yushang_at for v in fetch.call_args_list))
                return result
        line=compare(cur,prev)
        for token in ('12 月 15 日','39.0%','下降了 12.0 个百分点','4.0%'):self.assertIn(token,line)
        self.assertNotIn('成交额',compare(cur,dict(prev,amount_scope='另一市场')))
        self.assertNotIn('成交额',compare(cur,dict(prev,amount=0)))
        self.assertFalse(compare(dict(cur,collected_at='2026-12-16T08:11:00Z')))
        self.assertFalse(compare(dict(cur,breadth=dict(cur['breadth'],total=101))))
        self.assertFalse(compare(cur,dict(prev,breadth=dict(prev['breadth'],source='乙'))))
        self.assertFalse(compare(cur,dict(prev,breadth=dict(prev['breadth'],scope='全市场'))))
        self.assertFalse(compare(dict(cur,status='unavailable')))

    def test_yushang_bad_input_never_exposes_model_credentials_in_intermediate_report(self):
        self.host._yushang_news(yushang_title='订单披露'+yushang_fixture._YUSHANG_KEY)
        self.host._yushang_generate()
        self.call.assert_not_called()
        self.assertNotIn(yushang_fixture._YUSHANG_KEY,str(self.pick()))
        self.assertNotIn(yushang_fixture._YUSHANG_KEY,str(self.host._yushang_get()))

    def test_yushang_markdown_body_is_published_without_editorial_checks(self):
        self.host._yushang_news(yushang_title='美国11月核心PPI环比上涨0.4%，高于市场预期的0.2%。')
        yushang_cases = (
            ('premarket', '11月美国核心PPI环比上涨0.4%，高于市场预期的0.2%。'),
            ('midday', '## 自定小节\n\n- **11月日本核心PPI环比上涨0.4%。**'),
            ('postmarket', '## 行情证据\n\n模型说该值下跌99.99%。[模型给出的链接](https://fixture.invalid/data) '
                           '[来源1](news:nonexistent) 【M99 自拟引用】\n\n## 分析缺口\n\n正文的非模板段落。'),
        )
        for yushang_kind, yushang_body in yushang_cases:
            with self.subTest(kind=yushang_kind):
                self.call.side_effect = lambda *args: self.host._yushang_reply(*args, yushang_body)
                self.assertTrue(self.host._yushang_generate(yushang_kind)['queued'])
                yushang_item = next(v for v in self.app.state()['items'] if v['type'] == yushang_kind)
                self.assertEqual(yushang_item['status'], 'success')
                self.assertFalse(yushang_item['evidence_only'])
                self.assertFalse(yushang_item['retryable'])
                self.assertEqual(yushang_item['text'].split('\n\n', 2)[2], yushang_body)
                self.assertEqual(self.host._yushang_get('type=' + yushang_kind)['text'], yushang_item['text'])
                self.assertEqual([v['id'] for v in yushang_item['evidence']], ['article-1'])
        self.assertEqual(self.call.call_count, 3)

    def test_yushang_legacy_projection_keeps_cutoffs_not_appendices(self):
        text = ('# 晚报\n\n## 行情证据\n\n新闻截止：16:10\n\n行情补充观察截止：17:35\n\n【M01 行情】\n\n'
                '## 事件时间线与传导\n\n- 交付可能受影响。 [来源1](news:article-1) 【M01 行情】\n\n'
                '## 报道时间线（按发布时间）\n\n- 旧新闻和出处')
        reader = yushang_brief._yushang_reader_text(text)
        for k in ('16:10','17:35','交付可能受影响。'):self.assertIn(k, reader)
        for k in ('【M','来源1','报道时间线','旧新闻和出处','news:','行情证据'):self.assertNotIn(k,reader)

    def test_yushang_reader_never_promotes_legacy_market_bullets_to_analysis(self):
        yushang_first = '# 盘后复盘 · 2026-12-18（北京时间）\n\n## 行情证据\n\n观察截止：16:10\n\n'
        yushang_first += '- 同日观察｜市场数字摘录（M01）。\n- ETF 代理样本摘录（M12）。\n\n'
        yushang_last = '\n\n## 报道时间线（按发布时间；不代表因果或首发）\n\n- 资料（M03）。'
        yushang_analysis = '指数与多数个股背离，M2 与交易活跃度是不同指标。'
        yushang_complete = yushang_first + '## 市场结构与分化\n\n- ' + yushang_analysis + ' 【M01 市场宽度】 [来源1](news:report_1)' + yushang_last
        yushang_status = yushang_first + '## 分析缺口\n\n局部修复失败。' + yushang_last
        self.assertEqual(yushang_brief._yushang_reader_text(yushang_complete).split('\n\n')[1:],
                         ['观察截止：16:10', '## 市场结构与分化', '- ' + yushang_analysis])
        self.assertEqual(yushang_brief._yushang_reader_text(yushang_status).split('\n\n')[1:],
                         ['观察截止：16:10', '本期未完成分析。'])

    def test_yushang_blank_final_fails_without_resend_and_manual_regeneration_succeeds(self):
        self.news()
        self.call.side_effect = lambda *args: self.host._yushang_reply(*args, ' \t\n ')
        self.host._yushang_generate()
        item=self.pick()
        self.assertEqual(item['status'],'failed')
        self.assertEqual(item['error'], '模型未返回兼容的生成响应。')
        self.assertIsNone(item['text'])
        self.assertIsNone(self.host._yushang_get())
        self.assertEqual(self.call.call_count,1)
        self.assertNotIn('repair',str(self.call.call_args))
        self.assertTrue(item['retryable'])
        self.call.side_effect=self.host._yushang_deep_reply
        self.app.action(dict(action='regenerate',date=item['date'],type='premarket',confirm=True,
                             retry_token=item['retry_token'],supplement=None))
        self.assertEqual(self.pick()['status'],'success')
        self.assertEqual(self.call.call_count,2)
        self.assertEqual([r['status'] for r in self.pick()['retry_history']],['success','failed'])
        self.assertFalse(self.pick()['retryable'])

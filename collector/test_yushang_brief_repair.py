"""The model article is archived verbatim: no review, repair turn, or local draft."""
from datetime import datetime
import copy
import json
import threading
import unittest
from unittest.mock import Mock, patch

import test_yushang_brief_agent as yushang_fixture
import test_yushang_briefing as yushang_adapter_fixture
from yushang_brief_agent import YUSHANG_MODEL_JSON_ERROR, YushangBriefAgent, yushang_brief_public_text

_YUSHANG_CUTOFF = datetime.fromisoformat('2026-12-15T16:10:00+08:00')
_YUSHANG_OBSERVATION = datetime.fromisoformat('2026-12-15T08:24:12+00:00')
_YUSHANG_WIDTH = yushang_fixture._yushang_fact('M01', dict(trade_date='2026-12-15', adv=1416, dec=3699, flat=102,
    total=5217, scope='沪深样本', basis='post_close'), yushang_label='市场宽度', yushang_at='2026-12-15T15:01:00+08:00')
_YUSHANG_COMPARISON = ('沪深上涨占比较 12 月 14 日的 39.0% 下降了 11.8 个百分点（按两日未取整的比例计算）。'
                       '沪深成交额同期增加 3.7%。')


class YushangBriefSingleFinalTest(unittest.TestCase):
    def _yushang_agent(self, yushang_tools=None, *, yushang_news=None, **yushang_options):
        return YushangBriefAgent('postmarket', yushang_options.pop('yushang_cutoff', _YUSHANG_CUTOFF),
            yushang_fixture._YUSHANG_NEWS if yushang_news is None else yushang_news,
            threading.Event(), yushang_tools, '核对需求与补库', **yushang_options)

    def _yushang_tools(self, *yushang_facts):
        return yushang_fixture.YushangBriefAgentTest()._yushang_tools(yushang_facts)

    def _yushang_turns(self, *yushang_responses):
        return yushang_fixture.YushangBriefAgentTest()._yushang_turns(*yushang_responses, yushang_adapter=True)

    def test_yushang_preserves_previously_rejected_rows_in_either_stage_without_repair(self):
        yushang_rows = (
            dict(text='看需求 https://discard.invalid/raw', refs=['N01']),
            dict(text='再看合同。', refs=['N99']),
            dict(text='若有改善，则买入。', refs=['N01']),
            dict(text='关注＜div＞REJECTED_HTML＜/div＞。', refs=['N01']),
            dict(text='关注 &lt;div&gt;REJECTED_HTML&lt;/div&gt;。', refs=['N01']),
        )
        for yushang_forced in (False, True):
            with self.subTest(forced=yushang_forced):
                yushang_tools = self._yushang_tools(_YUSHANG_WIDTH)
                yushang_tools.run.return_value = []
                yushang_final = copy.deepcopy(yushang_fixture._YUSHANG_FINAL)
                yushang_final['final']['watch'].extend(yushang_rows)
                yushang_before = [yushang_fixture._yushang_call()] if yushang_forced else []
                yushang_turn = self._yushang_turns(*yushang_before, yushang_final)
                yushang_report, yushang_metadata = self._yushang_agent(yushang_tools).run(yushang_turn)
                self.assertEqual(yushang_turn.call_count, 1 + yushang_forced)
                self.assertEqual(yushang_tools.run.call_count, int(yushang_forced))
                self.assertNotIn('repair', json.loads(yushang_turn.call_args.args[1]))
                self.assertEqual(yushang_report.split('\n\n')[2:], [
                    '## 消息与影响', yushang_final['final']['transmission'][0]['text'],
                    '## 反证与替代解释', yushang_final['final']['counter'][0]['text'],
                    '## 下一步怎么验证', *(v['text'] for v in yushang_final['final']['watch']),
                ])
                self.assertEqual([v['id'] for v in yushang_metadata], ['fixture-article'])

    def test_yushang_no_template_required_and_legacy_string_or_partial_sections_work(self):
        yushang_body = '交付比标题更值得跟踪。\n\n### 怎么观察\n- 先看**订单**，再看回款。'
        yushang_complete = yushang_fixture._YUSHANG_FINAL['final']
        yushang_first = '## 消息与影响\n\n' + yushang_complete['transmission'][0]['text']
        yushang_counter = '## 反证与替代解释\n\n' + yushang_complete['counter'][0]['text']
        yushang_watch = '## 下一步怎么验证\n\n' + yushang_complete['watch'][0]['text']
        for yushang_answer, yushang_expected in (
                (yushang_body, yushang_body), ({'final': yushang_body}, yushang_body),
                ({'final': {'transmission': yushang_complete['transmission']}}, yushang_first),
                ({'final': dict(yushang_complete, counter=[])}, '\n\n'.join((yushang_first, yushang_watch))),
                ({'final': dict(yushang_complete, surprise='unexpected')}, '\n\n'.join((yushang_first, yushang_counter, yushang_watch)))):
            with self.subTest(answer=yushang_answer):
                yushang_turn = self._yushang_turns(yushang_answer)
                yushang_report, _ = self._yushang_agent().run(yushang_turn)
                self.assertEqual(yushang_report, '# 盘后复盘 · 2026-12-15\n\n观察截止：2026-12-15 16:10:00（北京时间）。\n\n' + yushang_expected)
                yushang_turn.assert_called_once()

    def test_yushang_preserves_model_prose_repetition_punctuation_and_optional_structure(self):
        yushang_final = copy.deepcopy(yushang_fixture._YUSHANG_FINAL)
        yushang_original = '订单兑现仍是关键 — 同时观察承接。盘后再核对交付(不要只看指数)，关注后续表现'
        yushang_final['final']['transmission'][0]['text'] = yushang_original
        yushang_final['final']['counter'][0]['text'] = yushang_original
        yushang_final['final']['watch'].append(dict(text='（倘若供应恢复，成本压力可能减轻。）相反，或许只是渠道去库！', refs=['N01']))
        yushang_agent = self._yushang_agent(self._yushang_tools(_YUSHANG_WIDTH))
        yushang_turn = self._yushang_turns(yushang_final)
        yushang_report, yushang_refs = yushang_agent.run(yushang_turn)
        self.assertEqual(yushang_turn.call_count, 1)
        self.assertEqual(yushang_report.count(yushang_original), 2)
        self.assertIn(yushang_final['final']['watch'][-1]['text'], yushang_report)
        self.assertEqual([v['id'] for v in yushang_refs], ['fixture-article'])
        self.assertNotRegex(yushang_report, '基础版|增强版|深度版|N01|M01|## 盘面与分化')

    def test_yushang_unmatched_metric_value_scope_or_direction_are_not_repaired(self):
        yushang_news = [dict(yushang_fixture._YUSHANG_NEWS[0], title='11月我国工业机器人产量同比增长17.2%',
            excerpt='高技术制造业增加值同比增长18.3%。央行披露M2同比增长8.0%。')]
        yushang_agent = self._yushang_agent(self._yushang_tools(_YUSHANG_WIDTH), yushang_news=yushang_news)
        yushang_agent.yushang_comparison = _YUSHANG_COMPARISON
        yushang_final = copy.deepcopy(yushang_fixture._YUSHANG_FINAL)
        yushang_good = ('11月工业机器人产量同比增长 17.2%。', '高技术制造业增加值同比增长18.3%。',
                        '央行披露M2同比增长8.0%。', '沪深上涨占比降至27.1%。',
                        '沪深上涨占比从39.0%降至27.1%。', '沪深下跌比上涨多2283家。', '成交额增加3.7%。')
        yushang_final['final']['structure'] = [dict(text=v, refs=['N01', 'M01']) for v in yushang_good]
        yushang_unmatched = ('11月工业机器人产量同比增长 18.3%。', '11月工业机器人产量同比下降17.2%。',
                '沪深上涨占比降至27.2%。', '沪深上涨占比升至27.1%。', '沪深上涨占比从3.7%降至27.1%。',
                '港股下跌比上涨多2283家。', '沪深上涨比下跌多2283家。', '成交额减少3.7%。',
                '周末休市。', '关注６０００９９。', '关注 $nvda。', '关注 NVDATEST。', '关注 news:local。')
        yushang_final['final']['structure'].extend(dict(text=v, refs=['N99', 'M01']) for v in yushang_unmatched)
        yushang_turn = self._yushang_turns(yushang_final)
        yushang_report, _ = yushang_agent.run(yushang_turn)
        yushang_context = json.loads(yushang_turn.call_args.args[1])['context']
        self.assertEqual(yushang_context, yushang_brief_public_text(_YUSHANG_COMPARISON))
        self.assertNotIn(yushang_context, yushang_report)
        self.assertNotIn(_YUSHANG_COMPARISON, yushang_report)
        self.assertEqual(yushang_report.split('## 盘面与分化\n\n', 1)[1].split('\n\n## 反证与替代解释', 1)[0],
                         '\n\n'.join((*yushang_good, *yushang_unmatched)))
        yushang_turn.assert_called_once()

    def test_yushang_1218_regression_preserves_natural_trading_day_phrasing(self):
        # Synthetic repro from the Dec. 18 incident; not the original production model output.
        yushang_index = yushang_fixture._yushang_fact('M01', dict(trade_date='2026-12-18', basis='post_close',
            name='上证指数', code='sh000001', pct=0.10), yushang_at='2026-12-18T15:00:00+08:00')
        yushang_width = yushang_fixture._yushang_fact('M02', dict(trade_date='2026-12-18', basis='post_close',
            adv=1585, scope='沪深'), yushang_at='2026-12-18T15:00:00+08:00')
        yushang_cutoff = datetime.fromisoformat('2026-12-18T16:10:00+08:00')
        for yushang_body in ('上证指数上涨0.10%。',
                             '当日上证指数上涨0.10%。\n\n当日沪深有1585家上涨。'):
            with self.subTest(body=yushang_body):
                yushang_tools = self._yushang_tools(yushang_index, yushang_width)
                yushang_turn = self._yushang_turns(yushang_body)
                yushang_report, _ = self._yushang_agent(yushang_tools, yushang_cutoff=yushang_cutoff).run(yushang_turn)
                self.assertEqual(yushang_report, '# 盘后复盘 · 2026-12-18\n\n观察截止：2026-12-18 16:10:00（北京时间）。\n\n' + yushang_body)
                yushang_tools.initial.assert_called_once()
                self.assertEqual([v['id'] for v in json.loads(yushang_turn.call_args.args[1])['facts']], ['M01', 'M02'])
                yushang_turn.assert_called_once()

    def test_yushang_supplement_keeps_separate_cutoffs_and_rejects_late_news_facts(self):
        yushang_tools = self._yushang_tools(
            yushang_fixture._yushang_fact('M01', dict(code='sh000001', name='补充观察样本', pct=1.25),
                yushang_at='2026-12-15T16:22:00+08:00'),
            yushang_fixture._yushang_fact('M02', dict(ref='N01', title='迟到报道线索'), yushang_at='2026-12-15T16:22:00+08:00'),
            yushang_fixture._yushang_fact('M03', dict(code='sh000001', name='越界行情', pct=99),
                yushang_at='2026-12-15T16:24:13+08:00'),
            yushang_fixture._yushang_fact('M04', dict(trade_date='2026-12-15', published_at='2026-12-15T16:11:00+08:00',
                code='sh000001', name='迟出资料', pct=99)))
        yushang_turn = self._yushang_turns(yushang_fixture._YUSHANG_FINAL)
        yushang_agent = self._yushang_agent(yushang_tools, yushang_cutoff=_YUSHANG_OBSERVATION, yushang_news_cutoff=_YUSHANG_CUTOFF)
        yushang_report, _ = yushang_agent.run(yushang_turn)
        yushang_payload = json.loads(yushang_turn.call_args.args[1])
        self.assertEqual(yushang_payload['news_cutoff'], '2026-12-15T16:10:00+08:00')
        self.assertEqual(yushang_payload['market_supplement']['observed_through'], '2026-12-15T16:24:12+08:00')
        self.assertEqual([v['id'] for v in yushang_payload['facts']], ['M01'])
        self.assertIn('# 盘后复盘 · 2026-12-15', yushang_report)
        self.assertIn('16:10', yushang_report)
        self.assertIn('16:24', yushang_report)
        self.assertRegex(yushang_report, '补充|补采|后补')
        self.assertEqual(yushang_payload['facts'][0]['body']['pct'], 1.25)
        self.assertNotRegex(yushang_report, '越界行情|迟到报道线索|迟出资料|补充观察样本')
        for yushang_override in (dict(published_at='2026-12-15T16:10:01+08:00'),
                                 dict(received_at='2026-12-15T16:10:01+08:00'),
                                 dict(received='2026-12-15T16:10:01+08:00'), dict(published_at='无时区')):
            yushang_news = [dict(yushang_fixture._YUSHANG_NEWS[0], **yushang_override)]
            with self.subTest(override=yushang_override), self.assertRaisesRegex(ValueError, '超过新闻截止'):
                self._yushang_agent(yushang_news=yushang_news, yushang_cutoff=_YUSHANG_OBSERVATION,
                    yushang_news_cutoff=_YUSHANG_CUTOFF)

    def test_yushang_agent_never_retries_adapter_exceptions_and_preserves_identity(self):
        yushang_tools = self._yushang_tools()
        yushang_tools.run.return_value = []
        for yushang_error in (YUSHANG_MODEL_JSON_ERROR, '简报用量日志未能确认，本期未续发。',
                '模型请求失败（HTTP 402）。', '简报模型或凭据已变更，本期未续发。',
                '简报响应包含敏感内容，已丢弃。', '模型请求超时。'):
            yushang_exc = RuntimeError(yushang_error)
            yushang_turn = Mock(side_effect=yushang_exc)
            with self.subTest(error=yushang_error), self.assertRaises(RuntimeError) as yushang_raised:
                self._yushang_agent(yushang_tools).run(yushang_turn)
            self.assertIs(yushang_raised.exception, yushang_exc)
            yushang_turn.assert_called_once()
        yushang_tools.run.assert_not_called()
        yushang_turn = Mock()
        yushang_agent = self._yushang_agent(yushang_tools, yushang_news=[])
        with self.assertRaisesRegex(ValueError, '没有可用于撰稿的材料'):
            yushang_agent.run(yushang_turn)
        self.assertEqual(yushang_agent.yushang_diagnostic, 'no_news')
        yushang_turn.assert_not_called()

    def test_yushang_complete_final_with_missing_usage_returns_once_in_either_stage(self):
        for yushang_forced in (False, True):
            with self.subTest(forced=yushang_forced):
                yushang_tools = self._yushang_tools()
                yushang_tools.run.return_value = []
                yushang_research = self._yushang_turns(yushang_fixture._yushang_call())
                def yushang_answer(yushang_system, yushang_payload, yushang_validate, yushang_deadline):
                    if yushang_forced and yushang_mock.call_count == 1:
                        return yushang_research(yushang_system, yushang_payload, yushang_validate, yushang_deadline)
                    return yushang_validate(json.dumps(yushang_fixture._YUSHANG_FINAL)), False
                yushang_mock = Mock(side_effect=yushang_answer)
                yushang_report, yushang_refs = self._yushang_agent(yushang_tools).run(yushang_mock)
                self.assertIn(yushang_fixture._YUSHANG_FINAL['final']['transmission'][0]['text'], yushang_report)
                self.assertEqual([v['id'] for v in yushang_refs], ['fixture-article'])
                self.assertEqual(yushang_mock.call_count, 1 + yushang_forced)
                self.assertEqual(yushang_tools.run.call_count, int(yushang_forced))


class YushangBriefSingleFinalAdapterTest(unittest.TestCase):
    def _yushang_adapter(self):
        yushang_host = yushang_adapter_fixture.YushangBriefingTest()
        self.addCleanup(yushang_host.doCleanups)
        yushang_host.setUp()
        yushang_host._yushang_bind(yushang_host._yushang_model())
        _, yushang_tools = yushang_host._yushang_deep()
        yushang_host._yushang_news()
        return yushang_host, yushang_tools

    def test_yushang_adapter_archives_raw_markdown_after_research_without_repair_or_checkpoint(self):
        yushang_host, yushang_tools = self._yushang_adapter()
        yushang_tools.run.return_value = []
        yushang_body = '先盯订单，**别只看标题**。  \n\n关注报错 https://discard.invalid/raw\n'
        yushang_replies = iter((json.dumps(yushang_fixture._yushang_call('evidence_timeline')), yushang_body))
        yushang_inputs = []
        def yushang_send(yushang_ep, yushang_payload):
            yushang_inputs.append(json.loads(yushang_payload['messages'][1]['content']))
            self.assertNotIn('response_format', yushang_payload)
            self.assertIsNone(yushang_host._yushang_get())
            return yushang_host._yushang_reply(yushang_ep, yushang_payload, next(yushang_replies))
        yushang_host.yushang_transport.side_effect = yushang_send
        yushang_host._yushang_generate()
        self.assertEqual(yushang_host.yushang_transport.call_count, 2)
        yushang_tools.run.assert_called_once()
        yushang_report = yushang_host._yushang_get()
        self.assertIsNotNone(yushang_report)
        self.assertEqual(yushang_report['text'].split('\n\n', 2)[2], yushang_body)
        yushang_logs = yushang_host.yushang_ai.state()['logs']
        self.assertEqual([(v['status'], v['input_tokens'], v['output_tokens']) for v in yushang_logs],
                         [('success', 42, 11), ('success', 42, 11)])
        self.assertEqual([len(v['catalog']) for v in yushang_inputs], [1, 0])
        self.assertTrue(all('repair' not in v for v in yushang_inputs))
        yushang_item = yushang_host.yushang_app.state()['items'][0]
        self.assertIsNone(yushang_item['error'])
        self.assertNotRegex(repr(yushang_logs), 'discard.invalid|fixture-sensitive-model-key')

    def test_yushang_adapter_archives_all_selected_metadata_not_fiction_or_late_news(self):
        yushang_host, _ = self._yushang_adapter()
        yushang_host._yushang_news('uncited', yushang_url='https://fixture.example/uncited')
        yushang_host._yushang_news('late', '2026-12-12T23:41:00Z', yushang_url='https://fixture.example/late')
        yushang_host._yushang_news('received-late', yushang_received='2026-12-12T23:41:00Z',
                                   yushang_url='https://fixture.example/received-late')
        yushang_host._yushang_news('local-url', yushang_url='file:///hidden')
        yushang_host._yushang_news('bad-source', yushang_source='', yushang_url='https://fixture.example/no-source')
        yushang_host._yushang_news('', yushang_url='https://fixture.example/no-id')
        yushang_body = '模型提到 [未知材料](https://invented.invalid/text)，来源仍由实际选材决定。'
        yushang_response = {'final': {'transmission': [{'text': yushang_body, 'refs': ['N99'],
            'id': 'invented', 'url': 'https://invented.invalid/text'}]}}
        yushang_host.yushang_transport.side_effect = lambda ep, p: yushang_host._yushang_deep_reply(ep, p, yushang_response)
        yushang_host._yushang_generate()
        yushang_host.yushang_transport.assert_called_once()
        yushang_item = yushang_host.yushang_app.state()['items'][0]
        self.assertIsNone(yushang_item['error'])
        self.assertCountEqual([v['id'] for v in yushang_item['evidence']], ['article-1', 'uncited'])
        self.assertTrue(all(set(v) == {'id', 'title', 'url', 'source', 'published_at'} for v in yushang_item['evidence']))
        self.assertEqual(yushang_host._yushang_get()['text'].split('\n\n')[2:], ['## 消息与影响', yushang_body])

    def test_yushang_local_daily_limit_does_not_block_final_after_research(self):
        yushang_host, yushang_tools = self._yushang_adapter()
        yushang_host._yushang_public_ai('settings', daily_limit=1)
        yushang_tools.run.return_value = []
        yushang_replies = iter((yushang_fixture._yushang_call('evidence_timeline'), yushang_adapter_fixture._YUSHANG_DEEP_FINAL))
        yushang_host.yushang_transport.side_effect = lambda ep, p: yushang_host._yushang_deep_reply(ep, p, next(yushang_replies))
        yushang_host._yushang_generate()
        self.assertEqual(yushang_host.yushang_transport.call_count, 2)
        self.assertIn(yushang_adapter_fixture._YUSHANG_DEEP_FINAL['final']['watch'][0]['text'], yushang_host._yushang_get()['text'])
        self.assertEqual([v['status'] for v in yushang_host.yushang_ai.state()['logs']], ['success', 'success'])

    def test_yushang_adapter_provider_balance_failure_never_retries_or_publishes_local_copy(self):
        yushang_host, yushang_tools = self._yushang_adapter()
        yushang_tools.run.return_value = []
        def yushang_send(yushang_ep, yushang_payload):
            if yushang_host.yushang_transport.call_count == 1:
                return yushang_host._yushang_deep_reply(yushang_ep, yushang_payload,
                    yushang_fixture._yushang_call('evidence_timeline'))
            raise ValueError('模型请求失败（HTTP 402）。')
        yushang_host.yushang_transport.side_effect = yushang_send
        yushang_host._yushang_generate()
        self.assertEqual(yushang_host.yushang_transport.call_count, 2)
        yushang_tools.run.assert_called_once()
        self.assertIsNone(yushang_host._yushang_get())
        self.assertIn('余额或可用额度不足', yushang_host.yushang_app.state()['items'][0]['error'])

    def test_yushang_adapter_stop_or_timeout_has_no_checkpoint_or_public_draft(self):
        for yushang_stop in (True, False):
            with self.subTest(stop=yushang_stop):
                yushang_host, _ = self._yushang_adapter()
                def yushang_send(yushang_ep, yushang_payload):
                    self.assertIsNone(yushang_host._yushang_get())
                    if yushang_stop:
                        yushang_host.yushang_stop.set()
                        return yushang_host._yushang_deep_reply(yushang_ep, yushang_payload)
                    raise ValueError('模型请求超时。')
                yushang_host.yushang_transport.side_effect = yushang_send
                with patch('yushang_briefing._YUSHANG_TIMEOUT_DELAYS', (0,) * 5):
                    yushang_host._yushang_generate()
                self.assertEqual(yushang_host.yushang_transport.call_count, 1 if yushang_stop else 6)
                self.assertIsNone(yushang_host._yushang_get())
                yushang_issue = '停止' if yushang_stop else '超时'
                self.assertIn(yushang_issue, yushang_host.yushang_app.state()['items'][0]['error'])
                yushang_host.doCleanups()

    def test_yushang_adapter_usage_missing_and_credential_leak_are_distinct(self):
        for yushang_mode in ('final', 'partial_legacy', 'tool', 'secret', 'empty_body', 'empty_transport', 'broken_protocol'):
            with self.subTest(mode=yushang_mode):
                yushang_host, yushang_tools = self._yushang_adapter()
                yushang_data = copy.deepcopy(yushang_adapter_fixture._YUSHANG_DEEP_FINAL)
                if yushang_mode == 'secret':
                    yushang_data['final']['watch'][0]['text'] = yushang_adapter_fixture._YUSHANG_KEY
                elif yushang_mode == 'partial_legacy':
                    yushang_data['final'].pop('watch')
                elif yushang_mode == 'tool':
                    yushang_data = yushang_fixture._yushang_call('evidence_timeline')
                elif yushang_mode == 'empty_body':
                    yushang_data = {'final': ''}
                def yushang_send(yushang_ep, yushang_payload):
                    if yushang_mode == 'broken_protocol':
                        return {'choices': [{'message': {'content': {'text': '不是传输协议规定的字符串'}}, 'finish_reason': 'stop'}]}
                    if yushang_mode == 'empty_transport':
                        yushang_wire = yushang_host._yushang_reply(yushang_ep, yushang_payload, '')
                    else:
                        yushang_wire = yushang_host._yushang_deep_reply(yushang_ep, yushang_payload, yushang_data)
                    if yushang_mode != 'secret':
                        yushang_wire.pop('usage')
                    return yushang_wire
                yushang_host.yushang_transport.side_effect = yushang_send
                yushang_host._yushang_generate()
                yushang_host.yushang_transport.assert_called_once()
                yushang_tools.run.assert_not_called()
                yushang_logs = yushang_host.yushang_ai.state()['logs']
                yushang_item = yushang_host.yushang_app.state()['items'][0]
                self.assertNotIn(yushang_adapter_fixture._YUSHANG_KEY, repr(yushang_logs) + repr(yushang_item))
                yushang_report = yushang_host._yushang_get()
                if yushang_mode in ('final', 'partial_legacy'):
                    self.assertIsNotNone(yushang_report)
                    self.assertIn(yushang_data['final']['transmission'][0]['text'], yushang_report['text'])
                    if yushang_mode == 'partial_legacy':
                        self.assertNotIn('## 下一步怎么验证', yushang_report['text'])
                    self.assertEqual(yushang_logs[0]['status'], 'success')
                else:
                    self.assertIsNone(yushang_report)
                    self.assertIn({'tool': '未返回完整用量', 'secret': '包含敏感内容', 'empty_body': '未返回可发布的正文',
                                   'empty_transport': '未返回兼容的生成响应',
                                   'broken_protocol': '未返回兼容的生成响应'}[yushang_mode], yushang_item['error'])
                yushang_host.doCleanups()


if __name__ == '__main__':
    unittest.main()

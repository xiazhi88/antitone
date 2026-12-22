from datetime import datetime
import json
import threading
import time
import unittest
from unittest.mock import Mock, patch

from yushang_brief_agent import YushangBriefAgent

_YUSHANG_NEWS = [dict(ref='N01', id='fixture-article', title='光器件需求与某科技（300123）',
    excerpt='报道讨论光器件订单；仅内部附注 https://private.example/a?token=hidden-fixture',
    source='模拟源', published_at='2026-12-15T06:20:00+08:00', url='https://fixture.example/private')]
_YUSHANG_FINAL = {'final': {'transmission': [{'text': '若新增订单落地，影响可能沿光器件排产传到上游。', 'refs': ['N01']}],
    'counter': [{'text': '仅凭报道还不足以区分终端需求和补库。', 'refs': ['N01']}],
    'watch': [{'text': '关注交付兑现与客户确认；若需求没有跟上，供应链预期可能落空。', 'refs': ['N01']}]}}


def _yushang_fact(yushang_id, yushang_body, *, yushang_label='模拟行情', yushang_at='2026-12-15T14:30:00+08:00'):
    return dict(id=yushang_id, label=yushang_label, source='模拟公开源', as_of=yushang_at, body=yushang_body)


def _yushang_call(yushang_name='timeline', **yushang_args):
    return {'tool': {'name': yushang_name, 'args': yushang_args}}


class YushangBriefAgentTest(unittest.TestCase):
    def _yushang_agent(self, yushang_tools=None, *, yushang_kind='postmarket', yushang_time='16:10:00', yushang_deadline=None):
        return YushangBriefAgent(yushang_kind, datetime.fromisoformat('2026-12-15T' + yushang_time + '+08:00'),
                                 _YUSHANG_NEWS, threading.Event(), yushang_tools, '特别关注交付', yushang_deadline=yushang_deadline)

    def _yushang_tools(self, yushang_initial=()):
        yushang_tools = Mock()
        yushang_tools.catalog.return_value = [dict(name=v, description='fixture', args={}) for v in ('timeline', 'quote')]
        yushang_tools.initial.return_value = list(yushang_initial)
        return yushang_tools

    def _yushang_turns(self, *yushang_responses, yushang_adapter=False):
        yushang_iter = iter(yushang_responses)

        def yushang_answer(yushang_system, yushang_payload, yushang_validate, yushang_deadline):
            yushang_data = next(yushang_iter)
            yushang_raw = json.dumps(yushang_data, ensure_ascii=False) if not isinstance(yushang_data, str) else yushang_data
            try:
                return yushang_validate(yushang_raw), True
            except ValueError as yushang_exc:
                if not yushang_adapter:
                    raise
                return {'rejected': str(yushang_exc)}, True

        return Mock(side_effect=yushang_answer)

    def test_yushang_market_and_assets_from_actual_tool_shape(self):
        yushang_tools = self._yushang_tools([
            _yushang_fact('M01', dict(name='纳斯达克综合指数', code='us.IXIC', market='美股', basis='美东盘后来源快照',
                                      pct=-0.71, price=19300.45), yushang_at='2026-12-15T05:00:00+08:00'),
            _yushang_fact('M02', dict(trade_date='2026-12-15', basis='post_close',
                                      adv=735, dec=3496, flat=51, total=4282, scope='沪深 A 股'), yushang_label='市场宽度',
                                      yushang_at='2026-12-15T15:02:00+08:00'),
            _yushang_fact('M03', dict(trade_date='2026-12-15', basis='当日盘后归档观察（非交易所终值）',
                                      scope='沪深样本', total=0), yushang_label='盘后跌停', yushang_at=None),
            _yushang_fact('M04', dict(status='unavailable', note='来源无可核数据'), yushang_label='WTI 原油期货', yushang_at=None),
        ])
        yushang_tools.run.side_effect = [[_yushang_fact('M05', dict(ref='N01', title='光器件需求'))], [
            _yushang_fact('M06', dict(code='sz300123', name='某科技', pct=0.125, price=23.0, currency='CNY',
                evidence_refs=['N01'], basis='当期时点快照'), yushang_label='个股时点报价')]]
        yushang_final = json.loads(json.dumps(_YUSHANG_FINAL))
        yushang_final['final']['transmission'][0].update(refs=['N01', 'M05', 'M06'], asset_ref='M06')
        yushang_final['final']['structure'] = [{'text': '仅凭市场宽度不足以确认行业共振。', 'refs': ['M02']}]
        yushang_turn = self._yushang_turns({'tools': [_yushang_call()['tool'], _yushang_call('quote')['tool']]}, yushang_final)
        yushang_text, yushang_refs = self._yushang_agent(yushang_tools).run(yushang_turn)
        self.assertEqual(yushang_turn.call_count, 2)
        self.assertEqual(yushang_tools.run.call_count, 2)
        yushang_payload = json.loads(yushang_turn.call_args.args[1])
        self.assertEqual(yushang_payload['weekday'], '星期二')
        self.assertEqual([v['id'] for v in yushang_payload['facts']], ['M01', 'M02', 'M03', 'M04', 'M05', 'M06'])
        self.assertNotIn('private.example', str(yushang_payload))
        self.assertNotIn('hidden-fixture', str(yushang_payload))
        self.assertNotIn('fixture-article', str(yushang_payload))
        self.assertEqual(yushang_payload['facts'][0]['body']['pct'], -0.71)
        self.assertEqual([yushang_payload['facts'][1]['body'][v] for v in ('adv', 'dec', 'flat')], [735, 3496, 51])
        self.assertEqual(yushang_payload['facts'][2]['body']['total'], 0)
        self.assertEqual(yushang_payload['facts'][3]['body']['status'], 'unavailable')
        self.assertEqual(yushang_payload['facts'][-1]['body']['code'], 'sz300123')
        self.assertIn('影响可能沿光器件排产传到上游', yushang_text)
        self.assertEqual([v['id'] for v in yushang_refs], ['fixture-article'])
        self._yushang_public(yushang_text)

    def _yushang_public(self, yushang_text):
        yushang_lines = [v for v in yushang_text.splitlines() if v.strip()]
        self.assertTrue(yushang_lines[0].startswith('# '))
        self.assertRegex(yushang_lines[1], r'^(?:观察截止|新闻截止)：\d{4}-\d{2}-\d{2}')
        self.assertNotIn('hidden-fixture', yushang_text)
        self.assertNotIn('fixture-article', yushang_text)

    def test_yushang_structure_readout_and_conflict_visible_without_a_model_claim(self):
        yushang_tools = self._yushang_tools([
            _yushang_fact('M01', dict(trade_date='2026-12-15', adv=100, dec=120, flat=30, total=250, scope='沪深测试'), yushang_label='市场宽度'),
            _yushang_fact('M02', dict(trade_date='2026-12-15', basis='post_close', sector_basis='etf', sectors=[
                dict(name='甲', pct=1, as_of='2026-12-15T15:02:00+08:00'), dict(name='乙', pct=-2, as_of='2026-12-15T15:02:00+08:00')]), yushang_at=None),
            _yushang_fact('M03', dict(status='partial', issues=['炸板池价格冲突']), yushang_at=None)])
        yushang_tools.run.return_value = []
        yushang_turn = self._yushang_turns(_yushang_call(), _YUSHANG_FINAL, yushang_adapter=True)
        yushang_agent = self._yushang_agent(yushang_tools)
        yushang_text, _ = yushang_agent.run(yushang_turn)
        self.assertEqual(yushang_turn.call_count, 2)
        yushang_tools.run.assert_called_once()
        self._yushang_public(yushang_text)
        self.assertIn('tool_no_evidence', yushang_agent.yushang_diagnostic)
        self.assertNotRegex(yushang_text, '炸板池价格冲突|沪深测试')
        self.assertIn(_YUSHANG_FINAL['final']['counter'][0]['text'], yushang_text)
        self.assertEqual(yushang_agent.yushang_facts['M01']['body']['dec'], 120)
        self.assertEqual(yushang_agent.yushang_facts['M02']['body']['sector_basis'], 'etf')
        self.assertEqual(yushang_agent.yushang_facts['M03']['body']['issues'], ['炸板池价格冲突'])
        self.assertNotIn('tool_no_evidence', yushang_text)

    def test_yushang_long_batch_preserves_market_facts_and_all_news_refs(self):
        yushang_tools = self._yushang_tools([_yushang_fact('M01', dict(code='sh000001', name='演示指数', pct=1))])
        yushang_news = [dict(_YUSHANG_NEWS[0], ref=f'N{v:02}', id=f'article-{v}', title='新'*280, excerpt='摘'*900) for v in range(1,25)]
        yushang_agent = YushangBriefAgent('postmarket', datetime.fromisoformat('2026-12-15T16:10:00+08:00'),
                                         yushang_news, threading.Event(), yushang_tools, '核实')
        yushang_turn = self._yushang_turns(_YUSHANG_FINAL)
        yushang_agent.yushang_comparison = '沪深成交额同期增加 3.7%。' + '剩' * 100000
        self._yushang_public(yushang_agent.run(yushang_turn)[0])
        self.assertEqual(json.loads(yushang_turn.call_args.args[1])['context'], '沪深成交额同期增加 3.7%。')
        self.assertEqual(json.loads(yushang_turn.call_args.args[1])['facts'][0]['body']['name'], '演示指数')
        yushang_wire = yushang_turn.call_args.args[1]
        self.assertLessEqual(len(yushang_wire.encode()), 72000)
        self.assertEqual(len(json.loads(yushang_wire)['news']), 24)
        self.assertEqual(len(json.loads(yushang_wire)['catalog']), 2)

    def test_yushang_no_cap_on_progressing_turns(self):
        yushang_tools = self._yushang_tools()
        yushang_tools.run.side_effect = [[_yushang_fact(f'M{v:02}', dict(ref='N01', item=v))] for v in range(1, 29)]
        yushang_turn = self._yushang_turns(*(_yushang_call(item=v) for v in range(1, 29)), _YUSHANG_FINAL)
        yushang_report, _ = self._yushang_agent(yushang_tools).run(yushang_turn)
        self.assertIn('仅凭报道还不足以区分终端需求和补库', yushang_report)
        self._yushang_public(yushang_report)
        self.assertEqual(yushang_turn.call_count, 29)

    def test_yushang_empty_failed_repeated_and_duplicate_evidence_force_final_once(self):
        for yushang_return, yushang_reason, yushang_first in (
                ([], 'tool_no_evidence', False), (RuntimeError('private exception'), 'tool_unavailable', False),
                (_yushang_fact('M02', {'ref': 'N01'}), 'tool_no_evidence', True),
                (_yushang_fact('M02', {'status': 'unavailable'}), 'tool_no_evidence', False)):
            with self.subTest(reason=yushang_reason):
                yushang_tools = self._yushang_tools([_yushang_fact('M01', {'ref': 'N01'})] if yushang_first else [])
                if isinstance(yushang_return, RuntimeError):
                    yushang_tools.run.side_effect = yushang_return
                else:
                    yushang_tools.run.return_value = [yushang_return] if isinstance(yushang_return, dict) else yushang_return
                yushang_turn = self._yushang_turns(_yushang_call(), _YUSHANG_FINAL)
                yushang_agent = self._yushang_agent(yushang_tools)
                yushang_text, _ = yushang_agent.run(yushang_turn)
                self._yushang_public(yushang_text)
                self.assertIn('影响可能沿光器件排产传到上游', yushang_text)
                self.assertIn(yushang_reason, yushang_agent.yushang_diagnostic)
                self.assertNotIn('private exception', yushang_text + yushang_agent.yushang_diagnostic + str(yushang_turn.call_args_list))
                self.assertEqual(yushang_turn.call_count, 2)
                yushang_tools.run.assert_called_once()
                self.assertIn('final-only', yushang_turn.call_args.args[0])
                self.assertEqual(json.loads(yushang_turn.call_args.args[1])['catalog'], [])
        yushang_tools = self._yushang_tools()
        yushang_tools.run.side_effect = [[_yushang_fact('M01', {'ref': 'N01'})], [_yushang_fact('M02', {'ref': 'N01', 'tier': 2})]]
        yushang_call_a = _yushang_call(refs=['N02', 'N01'])['tool']
        yushang_call_b = _yushang_call(refs=['N01', 'N02'])['tool']
        yushang_call_c = _yushang_call('quote')['tool']
        yushang_turn = self._yushang_turns({'tools': [yushang_call_a, yushang_call_b]},
            {'tools': [yushang_call_b, yushang_call_c]}, {'tools': [yushang_call_c, yushang_call_c, yushang_call_a]},
            _YUSHANG_FINAL, yushang_adapter=True)
        yushang_agent = self._yushang_agent(yushang_tools)
        self._yushang_public(yushang_agent.run(yushang_turn)[0])
        self.assertEqual(yushang_agent.yushang_diagnostic, '')
        self.assertEqual(yushang_turn.call_count, 4)
        self.assertEqual(yushang_tools.run.call_count, 2)
        self.assertEqual([v['id'] for v in json.loads(yushang_turn.call_args.args[1])['facts']], ['M01', 'M02'])
        self.assertIn('final-only', yushang_turn.call_args.args[0])

    def test_yushang_input_fact_boundaries_do_not_edit_the_final(self):
        yushang_tools = self._yushang_tools([
            _yushang_fact('M01', dict(name='测试指数', code='sh000001', pct=-1.8)),
            _yushang_fact('M02', dict(name='晚到指数', code='sh000001', pct=10), yushang_at='2026-12-15T16:10:01+08:00'),
            _yushang_fact('M03', dict(refs=['N98'])), _yushang_fact('M04', dict(url='https://private.example/a')),
            _yushang_fact('M05', dict(status='scheduled', scheduled_at='2026-12-16T20:00:00+08:00'), yushang_at=None),
        ])
        yushang_rows = [dict(text=yushang_text, refs=[yushang_ref]) for yushang_text, yushang_ref in (
            ('若指数大涨，资金可能移向成长。', 'M01'), ('若测试指数翻升到99%，则可能扩散。', 'M01'),
            ('若明日休市，核对交易节奏。', 'M01'), ('关注 600099。', 'M01'),
            ('关注 schema.example', 'M01'), ('关注板块分化是否继续。', 'M02'),
            ('关注板块分化是否继续。', 'M03'), ('关注板块分化是否继续。', 'M04'),
            ('2026-12-16 20:00 是预告，不算已经发生。', 'M05'),
        )]
        yushang_turn = self._yushang_turns({'final': {'watch': yushang_rows}})
        yushang_report, yushang_metadata = self._yushang_agent(yushang_tools).run(yushang_turn)
        yushang_tools.initial.assert_called_once_with()
        yushang_turn.assert_called_once()
        yushang_facts = {v['id']: v['body'] for v in json.loads(yushang_turn.call_args.args[1])['facts']}
        self.assertEqual(yushang_facts, {
            'M01': {'name': '测试指数', 'code': 'sh000001', 'pct': -1.8},
            'M05': {'status': 'scheduled', 'scheduled_at': '2026-12-16T20:00:00+08:00'},
        })
        self.assertEqual(yushang_report.split('\n\n')[2:], ['## 下一步怎么验证', *(v['text'] for v in yushang_rows)])
        self.assertEqual([v['id'] for v in yushang_metadata], ['fixture-article'])

    def test_yushang_tool_whitelist_and_argument_schema_still_apply(self):
        yushang_schema = dict(type='object', required=['refs'], properties={
            'refs': dict(type='array', minItems=1, maxItems=2, uniqueItems=True,
                         items=dict(type='string', pattern='N[0-9]{2}')),
        })
        for yushang_request in (_yushang_call('fetch', url='https://private.example'), _yushang_call(),
                _yushang_call(refs='N01'), _yushang_call(refs=['https://private.example']),
                _yushang_call(refs=['N01', 'N01']), _yushang_call(refs=['N01'], extra='not allowlisted')):
            with self.subTest(request=yushang_request):
                yushang_tools = self._yushang_tools()
                yushang_tools.catalog.return_value = [dict(name='timeline', args=yushang_schema, description='fixture')]
                yushang_turn = self._yushang_turns(yushang_request, _YUSHANG_FINAL)
                with self.assertRaisesRegex(ValueError, '工具请求无效'):
                    self._yushang_agent(yushang_tools).run(yushang_turn)
                yushang_tools.run.assert_not_called()
                yushang_turn.assert_called_once()
        yushang_tools = self._yushang_tools()
        yushang_tools.catalog.return_value = [dict(name='timeline', args=yushang_schema, description='fixture')]
        yushang_tools.run.return_value = []
        yushang_turn = self._yushang_turns(_yushang_call(refs=['N01']), '按订单交付节奏观察。')
        yushang_report, _ = self._yushang_agent(yushang_tools).run(yushang_turn)
        yushang_tools.run.assert_called_once_with('timeline', {'refs': ['N01']})
        self.assertEqual(yushang_report.split('\n\n')[2:], ['按订单交付节奏观察。'])

    def test_yushang_early_same_day_close_stop_deadline_and_unknown_usage(self):
        yushang_tools = self._yushang_tools([_yushang_fact('M01', dict(trade_date='2026-12-15', basis='post_close',
            code='sh000001', pct=-1.8), yushang_at='2026-12-15T07:15:00+08:00')])
        yushang_turn = self._yushang_turns(_YUSHANG_FINAL)
        self._yushang_public(self._yushang_agent(yushang_tools, yushang_kind='premarket',
            yushang_time='07:40:00').run(yushang_turn)[0])
        self.assertEqual(json.loads(yushang_turn.call_args.args[1])['facts'], [])
        yushang_agent = self._yushang_agent(yushang_tools, yushang_deadline=time.monotonic() - 2)
        with self.assertRaisesRegex(RuntimeError, '时限已到'):
            yushang_agent.run(Mock())
        yushang_agent = self._yushang_agent(yushang_tools)
        yushang_agent.yushang_stop.set()
        with self.assertRaisesRegex(RuntimeError, '正在停止'):
            yushang_agent.run(Mock())
        yushang_agent = self._yushang_agent(yushang_tools)
        yushang_unknown = Mock(side_effect=lambda s, p, v, d: (v(json.dumps(_yushang_call())), False))
        with self.assertRaisesRegex(RuntimeError, '模型未返回完整用量，未续发'):
            yushang_agent.run(yushang_unknown)
        self.assertEqual(yushang_agent.yushang_diagnostic, 'usage_unknown')
        self.assertEqual(yushang_unknown.call_count, 1)
        yushang_tools.run.assert_not_called()

    def test_yushang_empty_or_broken_protocol_responses_do_not_retry_or_salvage(self):
        for yushang_raw in (' \r\n\t', '{"tool":{"name":"timeline","args":PRIVATE_INVALID_JSON',
                            '{"tool":{},"tool":{}}', '{"final":"稿件。","tools":[]}'):
            with self.subTest(raw=yushang_raw):
                yushang_tools = self._yushang_tools()
                yushang_tools.run.return_value = [_yushang_fact('M01', {'ref': 'N01'})]
                yushang_turn = self._yushang_turns(_yushang_call(), yushang_raw, _YUSHANG_FINAL, yushang_adapter=True)
                yushang_agent = self._yushang_agent(yushang_tools)
                with self.assertRaises(ValueError) as yushang_exc:
                    yushang_agent.run(yushang_turn)
                self.assertEqual(yushang_turn.call_count, 2)
                yushang_tools.run.assert_called_once()
                self.assertNotIn('PRIVATE_INVALID_JSON', str(yushang_exc.exception) + yushang_agent.yushang_diagnostic)
        yushang_agent = self._yushang_agent()
        yushang_turn = self._yushang_turns(_yushang_call(), yushang_adapter=True)
        with self.assertRaisesRegex(ValueError, '工具请求无效'):
            yushang_agent.run(yushang_turn)
        self.assertEqual(yushang_turn.call_count, 1)
        self.assertEqual(yushang_agent.yushang_diagnostic, 'tool_request')
        yushang_turn = Mock(return_value=({'rejected': 'PRIVATE_VALIDATOR_ERROR'}, True))
        with self.assertRaisesRegex(ValueError, '未返回可发布的正文') as yushang_exc:
            self._yushang_agent().run(yushang_turn)
        self.assertNotIn('PRIVATE_VALIDATOR_ERROR', str(yushang_exc.exception))
        yushang_turn.assert_called_once()

    def test_yushang_period_specific_editing_and_prompts(self):
        yushang_previous = _yushang_fact('M01', dict(trade_date='2026-12-14', code='sh000001', pct=-1.25,
            basis='post_close'), yushang_at='2026-12-14T15:00:00+08:00')
        yushang_morning = _yushang_fact('M02', dict(trade_date='2026-12-15', code='sh000001', pct=2.16,
            market='A股', basis='上午截面'), yushang_at='2026-12-15T11:30:00+08:00')
        yushang_close = _yushang_fact('M03', dict(trade_date='2026-12-15', code='sh000001', pct=3.79,
            basis='post_close'), yushang_at='2026-12-15T15:01:00+08:00')
        for yushang_kind, yushang_time, yushang_title, yushang_focus, yushang_ids in (
                ('premarket', '07:40:00', '盘前早报', '短暂高开与持续承接', ['M01']),
                ('midday', '12:10:00', '午间复盘', '成交比较只用相同时段', ['M01', 'M02']),
                ('postmarket', '16:10:00', '盘后复盘', '开盘时的预期和收盘时的结果', ['M01', 'M02', 'M03'])):
            with self.subTest(yushang_kind=yushang_kind):
                yushang_agent = self._yushang_agent(self._yushang_tools([yushang_previous, yushang_morning, yushang_close]),
                    yushang_kind=yushang_kind, yushang_time=yushang_time)
                yushang_turn = self._yushang_turns(_YUSHANG_FINAL)
                yushang_report, _ = yushang_agent.run(yushang_turn)
                self._yushang_public(yushang_report)
                self.assertTrue(yushang_report.startswith(f'# {yushang_title}'))
                yushang_system = yushang_turn.call_args.args[0]
                self.assertIn(yushang_focus, yushang_system)
                self.assertIn('Markdown', yushang_system)
                self.assertIn('不要照搬固定栏目', yushang_system)
                self.assertIn('不要返回 JSON 格式的稿件', yushang_system)
                self.assertEqual([v['id'] for v in json.loads(yushang_turn.call_args.args[1])['facts']], yushang_ids)

    def test_yushang_final_time_reserved_without_sending_an_extra_research_call(self):
        with patch('yushang_brief_agent.time.monotonic', return_value=1000) as yushang_clock:
            yushang_tools = self._yushang_tools()
            yushang_tools.run.return_value = [_yushang_fact('M01', {'ref': 'N01'})]
            yushang_agent = self._yushang_agent(yushang_tools, yushang_deadline=1300)
            def yushang_tool(*yushang_args):
                self.assertLess(yushang_args[3], 1300)
                yushang_clock.return_value = yushang_args[3]
                return yushang_args[2](json.dumps(_yushang_call())), True
            yushang_turn = Mock()
            yushang_final = self._yushang_turns(_YUSHANG_FINAL)
            yushang_turn.side_effect = lambda *v: yushang_tool(*v) if yushang_turn.call_count == 1 else yushang_final(*v)
            self._yushang_public(yushang_agent.run(yushang_turn)[0])
            self.assertEqual(yushang_turn.call_count, 2)
            self.assertEqual(yushang_final.call_args.args[3], 1300)
            self.assertIn('final-only', yushang_final.call_args.args[0])
            self.assertEqual(yushang_agent.yushang_diagnostic, 'final_reserve')
            yushang_tools.run.assert_not_called()

    def test_yushang_seed_remaps_colliding_tools_and_remains_private_until_final(self):
        yushang_tools = self._yushang_tools([_yushang_fact('M01', dict(code='sh000001', pct=1.2))])
        yushang_agent = self._yushang_agent(yushang_tools)
        self.assertTrue(yushang_agent.yushang_seed([_yushang_fact('M01', dict(code='sz399001', pct=-1.5))]))
        self.assertFalse(yushang_agent.yushang_seed([_yushang_fact('M02', dict(code='sh000001', pct=99),
            yushang_at='2026-12-15T16:10:01+08:00'), _yushang_fact('M03', dict(href='https://example.org'))]))
        yushang_mock = self._yushang_turns(_YUSHANG_FINAL)
        yushang_callback = Mock(side_effect=AssertionError('no local checkpoint'))
        yushang_agent.yushang_on_ready = yushang_callback
        self._yushang_public(yushang_agent.run(yushang_mock)[0])
        yushang_tools.initial.assert_called_once()
        yushang_mock.assert_called_once()
        yushang_callback.assert_not_called()
        self.assertFalse(hasattr(yushang_agent, 'yushang_rescue'))
        self.assertEqual({v['body']['pct'] for v in yushang_agent.yushang_facts.values()}, {-1.5, 1.2})
        self.assertEqual({v['id'] for v in json.loads(yushang_mock.call_args.args[1])['facts']}, {'M01', 'M99999'})


if __name__ == '__main__':
    unittest.main()

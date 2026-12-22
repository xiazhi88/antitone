"""Annotation-call contracts, with an in-memory database and a mocked transport."""
from contextlib import closing
import json
import sqlite3
import unittest
from unittest.mock import patch

import yushang_ai as ai


class YushangAnnotationContractTest(unittest.TestCase):
    def _yushang_item(self, **yushang_fields):
        return dict(id=1, summary='公司公告拟回购。', keywords='公司,回购,公告', title_zh='回购公告',
                    importance=3, sentiment=0.2, sentiment_strength=2, region='CN',
                    content_type='announcement', certainty='plan', story_title='甲公司拟回购',
                    story_digest='甲公司公布回购计划。', **yushang_fields)

    def _yushang_parse(self, **yushang_fields):
        return ai._yushang_result(json.dumps({'items': [self._yushang_item(**yushang_fields)]}), yushang_v3=True)

    def _yushang_invoke(self, yushang_reply, yushang_prompt=ai.YUSHANG_DEFAULT_PROMPT, *,
                        yushang_protocol='openai_chat', yushang_title='回购公告', yushang_summary='订阅摘要'):
        yushang_endpoint = ai._YushangEndpoint('https://model.example.test/v1', 'fixture-model', yushang_protocol, 2, '')
        with patch.object(ai, '_yushang_request', return_value=yushang_reply) as yushang_request:
            yushang_result = ai._yushang_call(yushang_endpoint, ai._YushangUsage(),
                {'yushang_temperature': 0.2, 'yushang_max_tokens': 1024}, yushang_prompt,
                yushang_title, yushang_summary, (), '2026-12-12T00:00:00Z')
            yushang_request.assert_called_once()
            return yushang_result, yushang_request.call_args.args[1]

    def _yushang_chat(self, yushang_data):
        return {'choices': [{'message': {'content': json.dumps(yushang_data)}}]}

    def test_yushang_deployed_prompt_is_preserved_and_overlay_wins_on_wire(self):
        yushang_published = ai.YUSHANG_DEFAULT_PROMPT
        self.assertEqual(yushang_published, ai._YUSHANG_V3['prompt'])
        self.assertIn('主题码是必填项', yushang_published)
        yushang_tool = dict(type='function_call', name='process_news',
                            arguments=json.dumps({'items': [self._yushang_item(direction_confidence=0.72)]}))
        yushang_result, yushang_payload = self._yushang_invoke(
            {'output': [yushang_tool]}, yushang_protocol='openai_responses')
        self.assertEqual(yushang_result['direction_confidence'], 0.72)
        self.assertIn('优先于 instruction', yushang_payload['instructions'])
        self.assertIn('不猜测、不填默认值', yushang_payload['instructions'])
        self.assertEqual(json.loads(yushang_payload['input'])['instruction'], yushang_published)
        self.assertFalse(yushang_payload['store'])
        self.assertEqual(yushang_payload['tool_choice'], 'required')
        self.assertFalse(yushang_payload['tools'][0]['strict'])
        yushang_schema = yushang_payload['tools'][0]['parameters']['properties']['items']['items']
        self.assertNotIn('direction_confidence', yushang_schema['required'])
        self.assertNotIn('spillover_chain', yushang_schema['required'])
        self.assertIn('不是情绪强度', yushang_schema['properties']['direction_confidence']['description'])
        self.assertNotIn('必须', yushang_schema['properties']['taxonomy_codes']['description'])
        yushang_seed = ai._YUSHANG_V3['tool']['function']['parameters']['properties']['items']['items']
        self.assertIn('spillover_chain', yushang_seed['required'])
        self.assertNotIn('direction_confidence', yushang_seed['properties'])

    def test_yushang_custom_v3_templates_keep_one_render_and_honor_bounds(self):
        yushang_prompt = '用 process_news；自定义要求：{{title}} / {{summary}}。'
        yushang_title = '{{summary}}' + ('甲' * 600)
        yushang_summary = '乙' * 4001
        _, yushang_payload = self._yushang_invoke(self._yushang_chat({'items': [self._yushang_item()]}),
            yushang_prompt, yushang_title=yushang_title, yushang_summary=yushang_summary)
        yushang_input = json.loads(yushang_payload['messages'][1]['content'])
        self.assertEqual(yushang_input['instruction'], f'用 process_news；自定义要求：{yushang_title[:500]} / {yushang_summary[:4000]}。')
        self.assertEqual(yushang_input['news'], dict(id=1, title=yushang_title[:500], text=yushang_summary[:4000],
                                                   published_at='2026-12-12T00:00:00Z'))

    def test_yushang_legacy_function_call_and_plain_json_fallback(self):
        yushang_result, _ = self._yushang_invoke({'choices': [{'message': {'function_call': {
            'name': 'process_news', 'arguments': json.dumps({'items': [self._yushang_item()]})}}}]})
        self.assertEqual(yushang_result['schema_version'], 3)
        yushang_flat = dict(importance=2, sentiment=0.1, summary='简版摘要', tickers=['000001'], sectors=[], confidence=0.5)
        for yushang_prompt in (ai.YUSHANG_DEFAULT_PROMPT, ai._YUSHANG_LEGACY_PROMPT, '自定义 {{title}}'):
            with self.subTest(yushang_prompt=yushang_prompt[:30]):
                yushang_result, yushang_payload = self._yushang_invoke(self._yushang_chat(yushang_flat), yushang_prompt)
                self.assertEqual(yushang_result['tickers'], ['000001'])
                self.assertEqual(yushang_result['direction_confidence'], 0.5)
                self.assertNotIn('schema_version', yushang_result)
                self.assertEqual('tools' in yushang_payload, yushang_prompt == ai.YUSHANG_DEFAULT_PROMPT)

    def test_yushang_direction_score_never_falls_back_to_other_v3_scores(self):
        yushang_other = dict(confidence=0.99, finance_relevance=0.8, themes=[dict(code='theme.robot', confidence=0.84)],
                            market_impacts=[dict(market_code='market.cn_equity', relation='direct', confidence=0.85)])
        yushang_result = self._yushang_parse(**yushang_other)
        self.assertNotIn('direction_confidence', yushang_result)
        self.assertNotIn('confidence', yushang_result)
        for yushang_score in (None, True, '0.4', 1.5, -0.1, float('nan'), float('inf')):
            with self.subTest(yushang_score=yushang_score):
                yushang_result = self._yushang_parse(direction_confidence=yushang_score, **yushang_other)
                self.assertNotIn('direction_confidence', yushang_result)
                self.assertNotIn('confidence', yushang_result)
                if yushang_score is None:
                    self.assertNotIn('quality_flags', yushang_result)
                else:
                    self.assertEqual(yushang_result['quality_flags'], ['direction_confidence.invalid_value'])
        for yushang_score in (0, 0.42, 1):
            yushang_result = self._yushang_parse(direction_confidence=yushang_score, **yushang_other)
            self.assertEqual(yushang_result['direction_confidence'], yushang_score)
            self.assertEqual(yushang_result['confidence'], yushang_score)

    def test_yushang_bad_enrichment_isolated_from_valid_rows(self):
        yushang_result = self._yushang_parse(
            taxonomy_codes=['topic.corporate', 'topic.macro', 8, 'theme.robot', 'sector.energy', 'sector.energy', 'sector.fake'],
            themes=[dict(code='theme.robot', confidence=0.8), dict(code='theme.robot', confidence=0.9),
                    dict(code='theme.chip_domestic', confidence=0.59), dict(code='theme.fake', confidence=0.99), {}],
            entities=[dict(canonical_name='BYD', entity_type='company', role='subject', confidence=0.9),
                      dict(canonical_name='byd'), dict(canonical_name=' '), dict(canonical_name='乙公司', confidence=True),
                      dict(canonical_name='丙公司', role='invented'), dict(canonical_name='丁公司')],
            instruments=[dict(symbol='000001', market_code='market.cn_equity', role='subject', exchange=''),
                         dict(symbol='000001', market_code='market.cn_equity', role='subject', exchange='XSHE'),
                         dict(symbol='600030', market_code='market.cn_equity', role='analyst'),
                         dict(symbol='123456', market_code='market.cn_equity', role='subject', exchange='XHKG'),
                         dict(symbol='9988', market_code='market.hk_equity', exchange='XHKG'),
                         dict(symbol='09988', market_code='market.hk_equity'),
                         dict(symbol='NVDA', market_code='market.us_equity', exchange='XNAS'),
                         dict(symbol='NVDA.O', market_code='market.us_equity'),
                         dict(symbol='N-PX', market_code='market.us_equity'),
                         dict(symbol='0000123456', market_code='market.us_equity'),
                         dict(symbol='NVDA', market_code='market'), dict(symbol='沪深300', market_code='market.cn_equity'),
                         dict(symbol='600001', market_code='market.cn_equity', exchange='XXXX')],
            market_impacts=[dict(market_code='market.gold', relation='direct', direction='neutral', strength=0.4),
                            dict(market_code='market.gold', relation='direct'),
                            dict(market_code='market.usd', relation='spillover', direction='positive', rationale='利差变化'),
                            dict(market_code='market.cn_equity', relation='spillover', rationale=' '),
                            dict(market_code='market.oil', relation='direct', strength=3),
                            dict(market_code='market.oil', relation='sideways'),
                            dict(market_code='market.oil', relation='direct', direction='up'),
                            dict(market_code='market.fake', relation='direct')],
            spillover_chain=[dict(node='美债收益率', kind='bond', market='market.us_treasury', direction='positive', confidence=0.7),
                             dict(node='离岸汇率', kind='fx', direction='neutral'), dict(node='汇率', market='market.fake'),
                             dict(node='黄金', direction='up'), dict(node='股票', confidence=2), dict(node=' '), []],
            quality_flags=['fake_model_flag'], event_type='event.fake')
        self.assertEqual(yushang_result['taxonomy_codes'], ['topic.corporate', 'sector.energy'])
        self.assertEqual(yushang_result['sectors'], ['能源'])
        self.assertEqual(yushang_result['themes'], [dict(code='theme.robot', confidence=0.8)])
        self.assertEqual([v['canonical_name'] for v in yushang_result['entities']], ['BYD', '丁公司'])
        self.assertEqual([v['symbol'] for v in yushang_result['instruments']], ['000001', '600030', '9988', 'NVDA'])
        self.assertEqual(yushang_result['tickers'], ['000001'])
        self.assertEqual([v['market_code'] for v in yushang_result['market_impacts']], ['market.gold', 'market.usd'])
        self.assertEqual([v['node'] for v in yushang_result['spillover_chain']], ['美债收益率', '离岸汇率'])
        self.assertNotIn('event_type', yushang_result)
        self.assertEqual(set(yushang_result['quality_flags']), {
            'taxonomy_codes.invalid_entry', 'taxonomy_codes.duplicate', 'taxonomy_codes.limit_exceeded',
            'themes.invalid_entry', 'themes.duplicate', 'entities.invalid_entry', 'entities.duplicate',
            'instruments.invalid_entry', 'instruments.duplicate', 'market_impacts.invalid_entry',
            'market_impacts.duplicate', 'spillover_chain.invalid_entry', 'spillover_chain.unrecognized_kind',
            'event_type.invalid_value',
        })

    def test_yushang_limits_apply_after_removing_bad_and_duplicate_rows(self):
        yushang_result = self._yushang_parse(
            taxonomy_codes=['topic.energy', 'sector.fake', 'sector.energy', 'sector.energy',
                            'sector.materials', 'sector.technology'],
            themes=[dict(code='theme.fake', confidence=1), *[dict(code=yushang_code, confidence=0.9)
                    for yushang_code in ('theme.robot', 'theme.low_altitude', 'theme.computing', 'theme.ai_app')]],
            market_impacts=[dict(market_code=yushang_market, relation='direct') for yushang_market in
                            ('market.invalid', 'market.gold', 'market.oil', 'market.usd', 'market.us_treasury')],
            spillover_chain=[dict(node=' '), *[dict(node=f'节点{yushang_n}') for yushang_n in range(9)]])
        self.assertEqual(yushang_result['taxonomy_codes'], ['topic.energy', 'sector.energy', 'sector.materials'])
        self.assertEqual([v['code'] for v in yushang_result['themes']], ['theme.robot', 'theme.low_altitude', 'theme.computing'])
        self.assertEqual([v['market_code'] for v in yushang_result['market_impacts']], ['market.gold', 'market.oil', 'market.usd'])
        self.assertEqual([v['node'] for v in yushang_result['spillover_chain']], [f'节点{n}' for n in range(8)])
        for yushang_field in ('taxonomy_codes', 'themes', 'market_impacts', 'spillover_chain'):
            self.assertIn(f'{yushang_field}.limit_exceeded', yushang_result['quality_flags'])

    def test_yushang_classification_is_optional_and_core_is_still_validated(self):
        yushang_result = self._yushang_parse()
        for yushang_field in ('taxonomy_codes', 'themes', 'tickers', 'sectors'):
            self.assertEqual(yushang_result[yushang_field], [])
        self.assertNotIn('quality_flags', yushang_result)
        yushang_result = self._yushang_parse(taxonomy_codes='topic.finance', spillover_chain={})
        self.assertEqual(yushang_result['taxonomy_codes'], [])
        self.assertEqual(yushang_result['spillover_chain'], [])
        self.assertEqual(yushang_result['quality_flags'], ['spillover_chain.invalid_type', 'taxonomy_codes.invalid_type'])
        yushang_item = self._yushang_item()
        for yushang_items in ([], [yushang_item, yushang_item], [dict(yushang_item, id=True)],
                              [{k: v for k, v in yushang_item.items() if k != 'summary'}]):
            with self.assertRaises(ValueError):
                ai._yushang_result(json.dumps({'items': yushang_items}), yushang_v3=True)

    def test_yushang_initialization_does_not_rewrite_prompt_or_history(self):
        yushang_prompt = '自定义 process_news {{title}}\n保留原样。'
        yushang_result = '{"schema_version":3,"taxonomy_codes":["legacy.saved"],"sentiment":0.2}'
        with closing(sqlite3.connect(':memory:')) as yushang_db:
            ai.yushang_ai_init(yushang_db)
            yushang_db.execute('INSERT INTO yushang_ai_prompts VALUES(2, ?, ?)', ('then', yushang_prompt))
            yushang_db.execute('UPDATE yushang_ai_settings SET yushang_version=2')
            yushang_db.execute('INSERT INTO yushang_ai_results VALUES(?, ?, ?, ?)', ('news-old', yushang_result, 1, 'then'))
            ai.yushang_ai_init(yushang_db)
            self.assertEqual(yushang_db.execute('SELECT yushang_version,yushang_prompt FROM yushang_ai_prompts ORDER BY 1').fetchall(),
                             [(1, ai.YUSHANG_DEFAULT_PROMPT), (2, yushang_prompt)])
            self.assertEqual(yushang_db.execute('SELECT yushang_version FROM yushang_ai_settings').fetchone(), (2,))
            self.assertEqual(yushang_db.execute('SELECT result,version FROM yushang_ai_results').fetchone(), (yushang_result, 1))


if __name__ == '__main__':
    unittest.main()

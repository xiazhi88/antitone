"""Offline contract tests for the collector's public-item enrichment."""
from copy import deepcopy
import unittest

from yushang_enrichment import yushang_enrich


def _yushang_item(**yushang_fields):
    return {'id': 'rss-fixture', 'title': 'Fixture article', 'published_at': '2026-12-13T01:00:00Z',
            'story_id': 'rss-story', 'story_title': '原始事件标题', 'summary': '',
            'source': {'name': 'Fixture publisher', 'url': 'https://example.test/news/1'}, **yushang_fields}


def _yushang_ai(**yushang_fields):
    return {'schema_version': 3, 'content_type': 'report', **yushang_fields}


class YushangEnrichmentTest(unittest.TestCase):
    def test_v3_projection_preserves_provenance_and_uses_controlled_codes(self):
        yushang_raw = _yushang_item(
            title='大模型公司推出人工智能助理', summary='甲公司发布面向制造业的人工智能助理。',
            annotation_source='collector_ai', importance=4, sentiment=0.6, direction_confidence=0.8,
            ai_summary='模型摘要', ai_sectors=['科技'], source_sectors=['工业'], sectors=['工业', '科技'],
            ai_annotation=_yushang_ai(title_zh='模型翻译不覆盖中文原文', event_type='event.product_launch',
                                     taxonomy_codes=['topic.technology', 'sector.technology', 'topic.unknown', 'market.cn_equity'],
                                     themes=[{'code': 'theme.ai_app', 'confidence': 0.9}],
                                     entities=[{'canonical_name': '甲公司'}, {'canonical_name': '甲公司'}, {'canonical_name': '乙机构'}],
                                     quality_flags=['instruments.invalid_entry', 'instruments.invalid_entry', 123],
                                     story_title='模型说法', event_date='2026-12-12'))
        yushang_before = deepcopy(yushang_raw)
        yushang_out = yushang_enrich(yushang_raw)
        self.assertEqual(yushang_out['classification_status'], 'classified')
        self.assertEqual(yushang_out['taxonomy_codes'], ['topic.technology', 'sector.technology', 'sector.industrials', 'theme.ai_app'])
        self.assertEqual(yushang_out['sector_codes'], ['sector.technology', 'sector.industrials'])
        self.assertEqual(yushang_out['sectors'], ['工业', '科技'])
        self.assertEqual(yushang_out['topic_codes'], ['topic.technology'])
        self.assertEqual(yushang_out['theme_codes'], ['theme.ai_app'])
        self.assertEqual(yushang_out['classification_flags'], ['instruments.invalid_entry', 'invalid_taxonomy_code'])
        self.assertEqual(yushang_out['event_type'], 'event.product_launch')
        self.assertEqual(yushang_out['entities'], ['甲公司', '乙机构'])
        self.assertEqual(yushang_out['title_zh'], yushang_before['title'])
        for yushang_key in ('id', 'published_at', 'story_id', 'story_title', 'title', 'summary', 'source',
                            'ai_annotation', 'annotation_source', 'ai_summary', 'ai_sectors', 'source_sectors',
                            'sentiment', 'direction_confidence'):
            self.assertEqual(yushang_out[yushang_key], yushang_before[yushang_key])
        yushang_out['ai_annotation']['taxonomy_codes'].clear()
        yushang_out['source']['name'] = 'changed copy'
        self.assertEqual(yushang_raw, yushang_before)

    def test_missing_and_non_finance_do_not_become_macro(self):
        yushang_cases = [({}, 'unannotated'), ({'annotation_source': 'collector_ai'}, 'unclassified'),
                         ({'ai_annotation': _yushang_ai(region='CN')}, 'unclassified'),
                         ({'ai_annotation': _yushang_ai(content_type='non_finance', taxonomy_codes=['topic.macro', 'sector.macro'])},
                          'non_finance')]
        for yushang_fields, yushang_status in yushang_cases:
            with self.subTest(status=yushang_status):
                yushang_out = yushang_enrich(_yushang_item(**yushang_fields))
                self.assertEqual(yushang_out['classification_status'], yushang_status)
                for yushang_field in ('taxonomy_codes', 'sector_codes', 'theme_codes', 'topic_codes', 'markets'):
                    self.assertEqual(yushang_out[yushang_field], [])
                self.assertIsNone(yushang_out['origin_market'])
                self.assertIsNone(yushang_out['importance'])
                self.assertNotIn('confidence', yushang_out)
        self.assertIn('non_finance_taxonomy_conflict', yushang_out['classification_flags'])

    def test_battery_mismatch_has_explainable_flag_and_is_not_replaced_by_another_theme(self):
        yushang_out = yushang_enrich(_yushang_item(
            title='动力电池企业披露产量', summary='电芯产能增长。另有企业展示大模型。', ai_summary='模型说 AI 应用和固态电池。',
            ai_annotation=_yushang_ai(event_type='event.operations', taxonomy_codes=['topic.corporate', 'sector.new_energy'],
                                     themes=[{'code': 'theme.ai_app', 'confidence': 0.99},
                                             {'code': 'theme.solid_battery', 'confidence': 0.95},
                                             {'code': 'theme.energy_storage', 'confidence': 0.95},
                                             {'code': 'theme.robot'}])))
        self.assertEqual(yushang_out['taxonomy_codes'], ['topic.corporate', 'sector.new_energy'])
        self.assertEqual(yushang_out['classification_flags'], ['theme_cross_industry:theme.ai_app',
                         'theme_no_source_evidence:theme.solid_battery', 'theme_no_source_evidence:theme.energy_storage',
                         'theme_low_or_missing_confidence:theme.robot'])
        self.assertEqual(len(yushang_out['ai_annotation']['themes']), 4)
        yushang_out = yushang_enrich(_yushang_item(title='动力电池厂部署 AI 质检', ai_annotation=_yushang_ai(
            themes=[{'code': 'theme.ai_app', 'confidence': 0.9}])))
        self.assertEqual(yushang_out['theme_codes'], ['theme.ai_app'])

    def test_price_move_and_ambiguous_rates_do_not_create_themes(self):
        yushang_cases = [('机器人板块涨停', 'event.market_move', ['theme.robot'], 'theme_market_wrap:theme.robot'),
                         ('美联储讨论加息或降息', 'event.rate_decision', ['theme.rate_cut', 'theme.rate_hike'],
                          'theme_direction_ambiguous:theme.rate_cut')]
        for yushang_title, yushang_event, yushang_codes, yushang_flag in yushang_cases:
            with self.subTest(title=yushang_title):
                yushang_out = yushang_enrich(_yushang_item(title=yushang_title, ai_annotation=_yushang_ai(
                    event_type=yushang_event, themes=[{'code': yushang_code, 'confidence': 1} for yushang_code in yushang_codes])))
                self.assertEqual(yushang_out['theme_codes'], [])
                self.assertIn(yushang_flag, yushang_out['classification_flags'])

    def test_source_market_is_separate_from_parallel_impact_edges(self):
        yushang_impacts = [{'market_code': 'market.cn_equity', 'relation': 'direct', 'direction': 'negative'},
                           {'market_code': 'market.hk_equity', 'relation': 'spillover', 'rationale': '两地标的的流动性传导。',
                            'direction': 'negative', 'strength': 0.4, 'confidence': 0.6}]
        yushang_out = yushang_enrich(_yushang_item(markets=['market.cn_equity'], event_type='event.filing',
            title='甲公司披露财报', ai_annotation=_yushang_ai(event_type='event.earnings', market_impacts=yushang_impacts)))
        self.assertEqual(yushang_out['event_type'], 'event.earnings')
        self.assertEqual(yushang_out['markets'], ['market.cn_equity'])
        self.assertEqual(yushang_out['origin_market'], 'market.cn_equity')
        self.assertEqual(yushang_out['market_basis'], 'source')
        self.assertEqual(yushang_out['impact_markets'], ['market.cn_equity', 'market.hk_equity'])
        self.assertEqual(yushang_out['impact_relations'], ['direct', 'spillover'])
        self.assertEqual(yushang_out['market_impacts'], yushang_impacts)
        self.assertNotIn('confidence', yushang_out['market_impacts'][0])

    def test_region_or_spillover_or_unsupported_direct_is_not_origin(self):
        yushang_fields = {'title': '海外企业发布新品', 'summary': '某公司发售产品。'}
        for yushang_impacts in ([], [{'market_code': 'market.cn_equity', 'relation': 'spillover', 'rationale': '供应链传导'}],
                                 [{'market_code': 'market.us_equity', 'relation': 'direct', 'rationale': '模型认为是美国公司'}]):
            with self.subTest(impacts=yushang_impacts):
                yushang_out = yushang_enrich(_yushang_item(**yushang_fields, ai_annotation=_yushang_ai(
                    region='US', countries=['CN'], market_impacts=yushang_impacts)))
                self.assertIsNone(yushang_out['origin_market'])
                self.assertEqual(yushang_out['markets'], [])
                self.assertEqual(yushang_out['market_basis'], 'unknown')
                self.assertEqual(yushang_out['impact_relations'], [yushang_edge['relation'] for yushang_edge in yushang_impacts])

    def test_direct_with_explicit_underlying_and_sina_spillover_without_origin(self):
        yushang_out = yushang_enrich(_yushang_item(title='布伦特原油期货上行', ai_annotation=_yushang_ai(
            market_impacts=[{'market_code': 'market.oil', 'relation': 'direct'},
                            {'market_code': 'market.cn_equity', 'relation': 'spillover', 'rationale': '油价推升航空燃料成本。'}])))
        self.assertEqual(yushang_out['markets'], ['market.oil'])
        self.assertEqual(yushang_out['market_basis'], 'direct_text')
        self.assertEqual(yushang_out['origin_market'], 'market.oil')
        yushang_out = yushang_enrich(_yushang_item(title='海外风险或影响A股', markets=['market.cn_equity'],
            source={'name': '新浪财经 7×24 快讯', 'url': 'https://finance.sina.com.cn/7x24/2026-12-13/doc-fixture.shtml'},
            ai_annotation=_yushang_ai(market_impacts=[{'market_code': 'market.cn_equity', 'relation': 'spillover',
                                                     'rationale': '避险资金可能流出。'}])))
        self.assertIsNone(yushang_out['origin_market'])
        self.assertEqual(yushang_out['markets'], [])
        self.assertEqual(yushang_out['impact_relations'], ['spillover'])
        yushang_out = yushang_enrich(_yushang_item(title='港股午盘恒生指数上涨', markets=['market.hk_equity'],
            source={'name': '新浪财经 7×24 快讯', 'url': 'https://finance.sina.com.cn/7x24/2026-12-13/doc-fixture.shtml'}))
        self.assertEqual(yushang_out['origin_market'], 'market.hk_equity')
        self.assertEqual(yushang_out['market_basis'], 'source_text')
        self.assertEqual(yushang_out['market_impacts'], [])

    def test_structured_objects_keep_roles_and_chain_details_but_tickers_need_a_source(self):
        yushang_instruments = [{'symbol': '000001', 'exchange': 'XSHE', 'market_code': 'market.cn_equity', 'role': 'subject'},
                               {'symbol': '600519', 'exchange': 'XSHG', 'market_code': 'market.cn_equity', 'role': 'analyst'},
                               {'symbol': 'NVDA', 'exchange': 'XNAS', 'market_code': 'market.us_equity', 'direction': 'positive'}]
        yushang_chain = [{'node': '美债收益率', 'kind': 'bond', 'market': 'market.us_treasury', 'direction': 'positive',
                          'effect': '风险偏好下降', 'confidence': 0.7}, {'node': '港股', 'market': 'market.hk_equity'}]
        yushang_out = yushang_enrich(_yushang_item(title='A technology story', summary='数字 600519 仅示意，非来源证券标签。',
            tickers=['000001', '600519'], source_tickers=['000001'], ai_tickers=['000001', '600519'],
            ai_annotation=_yushang_ai(title_zh='科技新闻', spillover_chain=yushang_chain, instruments=yushang_instruments + [
                {'symbol': '000001.SZ', 'market_code': 'market.cn_equity'}, {'symbol': '0000000001', 'market_code': 'market.us_equity'},
                {'symbol': 'ABC', 'exchange': 'XSHE', 'market_code': 'market.us_equity'}])))
        self.assertEqual(yushang_out['instruments'], yushang_instruments)
        self.assertEqual(yushang_out['spillover_chain'], yushang_chain)
        self.assertEqual(yushang_out['title_zh'], '科技新闻')
        self.assertEqual(yushang_out['tickers'], ['000001', '600519'])
        self.assertEqual(yushang_out['ai_tickers'], ['000001', '600519'])
        self.assertEqual(yushang_out['source_tickers'], ['000001'])
        self.assertEqual(yushang_out['verified_tickers'], ['000001'])
        self.assertEqual(yushang_enrich(_yushang_item(tickers=['000001']))['verified_tickers'], ['000001'])
        self.assertEqual(yushang_enrich(_yushang_item(tickers=['000001'], annotation_source='collector_ai'))['verified_tickers'], [])

    def test_calibration_caps_generic_and_preserves_raw_without_forging_scores(self):
        yushang_out = yushang_enrich(_yushang_item(title='Culture festival opens', importance=5,
                                                    ai_annotation=_yushang_ai(finance_relevance=0.99)))
        self.assertEqual((yushang_out['finance_relevance'], yushang_out['importance_raw'], yushang_out['importance']), (0.18, 5, 2))
        self.assertNotIn('direction_confidence', yushang_out)
        yushang_out = yushang_enrich(_yushang_item(markets=['market.cn_macro'], importance=5, ai_annotation=_yushang_ai(finance_relevance=0)))
        self.assertEqual((yushang_out['finance_relevance'], yushang_out['importance']), (0, 2))
        yushang_out = yushang_enrich(_yushang_item(markets=['market.cn_macro'], event_type='event.macro_data', importance=5))
        self.assertEqual((yushang_out['finance_relevance'], yushang_out['importance'], yushang_out['origin_market']), (0.9, 5, 'market.cn_macro'))
        yushang_out = yushang_enrich(_yushang_item(importance=True, ai_annotation=_yushang_ai(finance_relevance=float('nan'))))
        self.assertIsNone(yushang_out['importance_raw'])
        self.assertIn('invalid_importance', yushang_out['classification_flags'])
        self.assertIn('invalid_finance_relevance', yushang_out['classification_flags'])

    def test_legacy_labels_and_annotation_fields_are_compatible(self):
        yushang_out = yushang_enrich(_yushang_item(annotation_source='collector_ai', ai_summary='旧版标注',
            sectors=['科技', '未收录行业'], ai_sectors=['未收录行业'], importance=3, confidence=0.2,
            source_tickers=[], ai_tickers=['600519'], tickers=['600519']))
        self.assertEqual(yushang_out['sectors'], ['科技', '未收录行业'])
        self.assertEqual(yushang_out['sector_codes'], ['sector.technology'])
        self.assertEqual(yushang_out['verified_tickers'], [])
        self.assertEqual(yushang_out['importance_raw'], 3)
        self.assertEqual(yushang_out['confidence'], 0.2)
        self.assertEqual(yushang_out['ai_summary'], '旧版标注')


if __name__ == '__main__':
    unittest.main()

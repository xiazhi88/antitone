import unittest
from yushang_enrichment import yushang_enrich


class YushangRadar(unittest.TestCase):
    def project(self,region='CN',codes=('topic.macro','sector.macro'),**extra):
        return yushang_enrich(dict(title='测试报道',summary='',ai_annotation=dict(
            schema_version=3,region=region,taxonomy_codes=list(codes),**extra)))

    def test_policy_and_rates(self):
        for region in ['CN','US','GLOBAL']:
            row=self.project(region,event_type='event.policy')
            self.assertEqual(row['radar_market'],'macro');self.assertIsNone(row['origin_market'])
            self.assertEqual(row['radar_sector'],'sector.macro')
        row=self.project('US',['topic.monetary_policy'],market_impacts=[dict(market_code='market.cn_equity',relation='spillover',rationale='资金成本')])
        self.assertEqual(row['radar_market'],'macro');self.assertEqual(row['impact_markets'],['market.cn_equity'])
        self.assertFalse(row['verified_tickers']);self.assertIsNone(row['origin_market'])

    def test_industry_and_ambiguous(self):
        for region,ring in [('US','us'),('HK','hk'),('CN','cn'),('GLOBAL',None)]:
            row=self.project(region,['topic.technology','sector.technology'])
            self.assertEqual(row['radar_market'],ring);self.assertIsNone(row['origin_market'])
        row=self.project('CN',['topic.corporate','sector.technology'],market_impacts=[
            dict(market_code='market.us_equity',relation='direct'),dict(market_code='market.hk_equity',relation='direct')])
        self.assertFalse(row['radar_eligible'])

    def test_no_invented_industry_or_nonfinance(self):
        for row in (yushang_enrich({'title':'未标注'}),self.project(codes=[]),self.project(codes=['topic.corporate']),
                    self.project(content_type='non_finance'),self.project(content_type='promo')):
            self.assertFalse(row['radar_eligible']);self.assertIsNone(row['radar_market'])

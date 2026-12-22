"""Network-free contract and feed regression tests."""
import http.client
import json
import os
import tempfile
import time
import unittest
from datetime import date, datetime, timezone
from email.message import Message
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

import yushang_calendar as yushang_cal


YUSHANG_SSE_SAMPLE = '''<h2>年度休市安排</h2><strong>2026年休市安排</strong><table>
<tr><td>元旦：</td><td>1月1日（星期四）至1月3日（星期六）休市，1月5日起照常开市。另外，1月4日为周末休市。</td></tr>
<tr><td>春节：</td><td>2月15日至23日休市，2月24日起照常开市。</td></tr>
<tr><td>清明节：</td><td>4月4日至4月6日休市。</td></tr>
<tr><td>劳动节：</td><td>5月1日至5月5日休市。</td></tr>
<tr><td>端午节：</td><td>6月19日休市，6月22日起照常开市。</td></tr>
<tr><td>中秋节：</td><td>9月25日至9月27日休市。</td></tr>
<tr><td>国庆节：</td><td>10月1日至10月7日休市。</td></tr>
</table><h2>相关公告</h2><p>2027年休市安排</p>'''.encode()
YUSHANG_NBS_LINK = yushang_cal.YUSHANG_NBS + '202512/t20251224_1962137.html'


def yushang_nbs_fixture(yushang_times=('9:30', '15:00'), yushang_note=True):
    def yushang_tr(yushang_cells):
        return '<tr>' + ''.join(f'<td>{yushang_cell}</td>' for yushang_cell in yushang_cells) + '</tr>'
    yushang_header = yushang_tr(['序号', '内容', *[f'{yushang_i}月' for yushang_i in range(1, 13)]])
    yushang_days = yushang_tr(['1', '采购经理指数月度报告', '31/六', '……', '4/三 注5 31/二', *(['……'] * 9)])
    yushang_end = yushang_tr(['注：计划可能调整。']) if yushang_note else ''
    return ('<meta name="ArticleTitle" content="2026年国家统计局主要统计信息发布日程表">' +
            yushang_header + yushang_days + yushang_tr(yushang_times) + yushang_end).encode()


def yushang_earn_fixture(yushang_code='300750', yushang_is_publish='1'):
    return {'SECURITY_CODE': yushang_code, 'SECUCODE': yushang_code + '.SZ', 'SECURITY_NAME_ABBR': '测试标的',
            'REPORT_DATE': '2026-09-30 00:00:00', 'REPORT_TYPE_NAME': '2026年 三季报', 'IS_PUBLISH': yushang_is_publish,
            'FIRST_APPOINT_DATE': '2026-10-20 00:00:00', 'APPOINT_PUBLISH_DATE': '2026-10-21 00:00:00',
            'ACTUAL_PUBLISH_DATE': '2026-10-22 00:00:00' if yushang_is_publish == '1' else None, 'BOARD_NAME': '电池'}


def yushang_earn_page(yushang_rows, yushang_pages=1, yushang_total=None):
    return json.dumps({'success': True, 'result': {'pages': yushang_pages, 'data': yushang_rows,
                      'count': len(yushang_rows) if yushang_total is None else yushang_total}}).encode()


class YushangCalendarTest(unittest.TestCase):
    def setUp(self):
        self.yushang_env = patch.dict(os.environ, {'YUSHANG_CALENDAR_FILE': '', 'YUSHANG_CALENDAR_OFFLINE': '0'})
        self.yushang_env.start()
        self.addCleanup(self.yushang_env.stop)
        self.yushang_guard = patch.object(yushang_cal, 'yushang_transport', side_effect=AssertionError('tests must not use the network'))
        self.yushang_guard.start()
        self.addCleanup(self.yushang_guard.stop)
        for yushang_store in (yushang_cal.YUSHANG_CACHE, yushang_cal.YUSHANG_HOST_LAST, yushang_cal.YUSHANG_HOST_BACKOFF):
            yushang_store.clear()
            self.addCleanup(yushang_store.clear)

    def test_yushang_invalid_parameters(self):
        for yushang_q in (None, '?market=cn', 'market=market.cn_equity', 'limit=0', 'limit=501', 'limit=1.0',
                          'limit=1&limit=2', 'market=', 'bogus=1', 'bad', 'limit=+3', 'limit=%FF', 'limit=%',
                          'status=future', 'sort=bad', 'importance=6', 'symbol=%2F', 'symbol=,,',
                          'symbol=' + ','.join('A' + str(yushang_i) for yushang_i in range(21)),
                          'from_at=2026-02-30', 'from_at=2026-01-01T00:00:00', 'from_at=2026-01-01T00:00:00+08:00',
                          'from_at=2026-01-01T00:00:00%2B08:65', 'from_at=2026-10-01&to_at=2026-09-30',
                          'from_at=2026-01-01&to_at=2027-01-01', 'from_at=2026-01-01&to_at=2029-01-01&calendar_category=holiday'):
            with self.subTest(query=yushang_q), self.assertRaises(ValueError):
                yushang_cal.yushang_calendar_request(yushang_q)

    def test_yushang_frontend_holiday_query_partial_year(self):
        yushang_q = ('event_type=event.market_holiday&market=cn&from_at=2025-12-31T16%3A00%3A00Z'
                     '&to_at=2027-12-30T16%3A00%3A00Z&limit=1')
        with patch.object(yushang_cal, 'yushang_fetch', return_value=YUSHANG_SSE_SAMPLE) as yushang_get:
            yushang_out = yushang_cal.yushang_calendar_request(yushang_q)
        self.assertEqual(yushang_get.call_args.args[0], yushang_cal.YUSHANG_SSE)
        self.assertEqual(yushang_get.call_count, 1)
        self.assertEqual(yushang_out['count'], 1)
        self.assertTrue(yushang_out['truncated'])
        self.assertTrue(yushang_out['partial'])
        self.assertEqual(yushang_out['cn_holiday']['covered_years'], [2026])
        self.assertEqual(yushang_out['cn_holiday']['missing_years'], [2027])
        self.assertIn('2026-01-02', yushang_out['cn_holiday']['closed_dates'])
        self.assertNotIn('2026-01-04', yushang_out['cn_holiday']['closed_dates'])
        self.assertEqual(yushang_out['items'][0]['scheduled_at'], '2026-01-01T00:00:00+08:00')
        self.assertEqual(yushang_out['items'][0]['market_status'], 'closed')
        self.assertEqual(yushang_out['items'][0]['tickers'], [])
        json.dumps(yushang_out)

    def test_yushang_holiday_empty_covered_differs_from_unavailable(self):
        yushang_q = 'market=cn&calendar_category=holiday&from_at=2026-12-01&to_at=2026-12-03'
        with patch.object(yushang_cal, 'yushang_fetch', return_value=YUSHANG_SSE_SAMPLE):
            self.assertEqual(yushang_cal.yushang_calendar_request(yushang_q)['cn_holiday']['status'], 'ok')
        for yushang_body in (YUSHANG_SSE_SAMPLE.replace('2026年休市安排'.encode(), b''),
                             YUSHANG_SSE_SAMPLE.replace('星期四'.encode(), '星期五'.encode()),
                             YUSHANG_SSE_SAMPLE.replace('端午节'.encode(), b''), None):
            with self.subTest(body=yushang_body), patch.object(yushang_cal, 'yushang_fetch', return_value=yushang_body,
                      side_effect=RuntimeError('HTTP 503') if yushang_body is None else None):
                yushang_out = yushang_cal.yushang_calendar_request(yushang_q)
                self.assertEqual(yushang_out['items'], [])
                self.assertTrue(yushang_out['partial'])
                self.assertEqual(yushang_out['cn_holiday']['status'], 'missing')
                self.assertEqual(yushang_out['cn_holiday']['missing_years'], [2026])
                self.assertNotIn('is_trading_day', yushang_out)

    def test_yushang_nbs_dates_with_same_month_and_bad_clock(self):
        yushang_events, yushang_bad = yushang_cal.yushang_nbs_events(yushang_nbs_fixture(), 2026, YUSHANG_NBS_LINK)
        self.assertEqual(yushang_bad, 0)
        self.assertEqual([yushang_row['scheduled_at'] for yushang_row in yushang_events],
                         ['2026-01-31T09:30:00+08:00', '2026-03-04T15:00:00+08:00', '2026-03-31T15:00:00+08:00'])
        with self.assertRaises(RuntimeError):
            yushang_cal.yushang_nbs_events(yushang_nbs_fixture(('9:30',)), 2026, YUSHANG_NBS_LINK)
        with self.assertRaises(RuntimeError):
            yushang_cal.yushang_nbs_events(yushang_nbs_fixture(), 2027, YUSHANG_NBS_LINK)
        self.assertEqual(yushang_cal.yushang_nbs_events(yushang_nbs_fixture(yushang_note=False), 2026, YUSHANG_NBS_LINK)[1], 1)

    def test_yushang_nbs_links_are_same_origin_and_exact_path(self):
        yushang_index = ('<a href="//other.test/xxgk/sjfb/fbrcb/202512/t20251224_1962137.html">2025年统计信息发布日程表</a>'
                         '<a href="./202512/t20251224_1962137.html">2026年国家统计局主要统计信息发布日程表</a>'
                         '<a href="./202512/t20251224_1962137.html?x=y">2027年统计信息发布日程表</a>').encode()
        self.assertEqual(yushang_cal.yushang_nbs_urls(yushang_index), {2026: YUSHANG_NBS_LINK})

    def test_yushang_eastmoney_pages_and_financial_fields(self):
        yushang_q = ('market=cn&event_type=event.earnings&from_at=2026-10-21&to_at=2026-10-22&symbol=SZ300750,002107.SZ'
                     '&sector=%E7%94%B5%E6%B1%A0')
        yushang_a = yushang_earn_fixture()
        yushang_b = yushang_earn_fixture('002107', '0')
        yushang_pages = [yushang_earn_page([yushang_a], 2, 2), yushang_earn_page([yushang_b], 2, 2)]
        with patch.object(yushang_cal, 'yushang_fetch', side_effect=yushang_pages) as yushang_get:
            yushang_out = yushang_cal.yushang_calendar_request(yushang_q)
        yushang_params = [parse_qs(urlsplit(yushang_call.args[0]).query) for yushang_call in yushang_get.call_args_list]
        self.assertEqual([yushang_params[0]['pageNumber'], yushang_params[1]['pageNumber']], [['1'], ['2']])
        self.assertIn('(SECURITY_CODE in ("002107","300750"))', yushang_params[0]['filter'][0])
        self.assertEqual(yushang_out['symbols'], ['300750', '002107'])
        self.assertFalse(yushang_out['partial'])
        yushang_first, yushang_second = yushang_out['items']
        self.assertEqual((yushang_first['symbol'], yushang_first['status'], yushang_first['scheduled_at']),
                         ('002107', 'scheduled', '2026-10-21T00:00:00+08:00'))
        self.assertEqual(yushang_second['tickers'], ['300750'])
        self.assertEqual(yushang_second['actual_at'], '2026-10-22T00:00:00+08:00')
        self.assertEqual(yushang_second['scheduled_at'], yushang_second['actual_at'])
        self.assertEqual(yushang_second['status'], 'released')
        self.assertTrue(yushang_second['date_only'])

    def test_yushang_upstream_empty_not_equivalent_to_error(self):
        yushang_q = 'market=cn&calendar_category=earnings&from_at=2026-10-21&to_at=2026-10-22'
        yushang_a = yushang_earn_page([yushang_earn_fixture()], 2, 2)
        for yushang_pages, yushang_expected in (([b'{"success":false,"code":9201,"result":null}'], 'ok'),
                 ([b'{"success":false,"code":400,"result":null}'], 'missing'), ([b'<html>login</html>'], 'missing'),
                 ([RuntimeError('HTTP 503')], 'missing'), ([yushang_earn_page([{}])], 'missing'),
                 ([yushang_a, RuntimeError('HTTP 429')], 'partial'), ([yushang_a, yushang_a], 'partial')):
            with self.subTest(expect=yushang_expected), patch.object(yushang_cal, 'yushang_fetch', side_effect=yushang_pages):
                yushang_out = yushang_cal.yushang_calendar_request(yushang_q)
                self.assertEqual(yushang_out['coverage']['cn_earnings']['status'], yushang_expected)
                self.assertEqual(yushang_out['count'], 1 if yushang_expected == 'partial' else 0)

    def test_yushang_unlock_and_ipo_data_do_not_imply_actuals(self):
        yushang_data = {'SECURITY_CODE': '300750', 'SECUCODE': '300750.SZ', 'SECURITY_NAME_ABBR': '测试标的',
                        'FREE_DATE': '2026-10-25', 'FREE_SHARES_TYPE': '股权激励限售股份', 'LIFT_MARKET_CAP': 42,
                        'TRADE_DATE': '2026-10-25', 'DATE_TYPE': '申购'}
        yushang_ipo = yushang_cal.yushang_report_event(yushang_data, 'equity')
        self.assertIn('申购', yushang_ipo['title'])
        self.assertEqual(yushang_ipo['event_type'], 'event.ipo')
        yushang_unlock = yushang_cal.yushang_report_event(yushang_data, 'unlock')
        self.assertIn('股权激励限售股份', yushang_unlock['title'])
        self.assertIsNone(yushang_unlock['actual_value'])
        self.assertEqual(yushang_unlock['status'], 'scheduled')

    def test_yushang_ff_week_not_market_holidays(self):
        yushang_ff_rows = [{'title': 'CPI y/y', 'country': 'USD', 'date': '2026-12-07T08:30:00-05:00',
                            'impact': 'High', 'previous': '2%', 'forecast': '3%'},
                           {'title': 'Bank Holiday', 'country': 'CAD', 'date': '2026-12-08T00:00:00-05:00', 'impact': 'Holiday'}]
        yushang_q = 'market=global&from_at=2026-12-07&to_at=2026-12-20&importance=5'
        with patch.object(yushang_cal, 'yushang_fetch', return_value=json.dumps(yushang_ff_rows).encode()):
            yushang_out = yushang_cal.yushang_calendar_request(yushang_q)
        self.assertEqual(yushang_out['coverage']['global_macro']['status'], 'partial')
        self.assertEqual(yushang_out['coverage']['global_macro']['to_date'], '2026-12-12')
        self.assertEqual(yushang_out['count'], 1)
        self.assertEqual(yushang_out['items'][0]['event_type'], 'event.inflation')
        self.assertEqual(yushang_out['items'][0]['forecast_value'], '3%')
        self.assertEqual(yushang_out['items'][0]['status'], 'scheduled')
        self.assertIsNone(yushang_out['items'][0]['actual_at'])

    def test_yushang_offline_local_calendar_and_order(self):
        yushang_origin = {'source_name': '测试来源', 'source_url': 'https://example.com/schedule'}
        yushang_closures = [{'date': f'2026-01-{yushang_day:02d}', 'name': '测试假期'} for yushang_day in range(1, 8)]
        yushang_fixture = {'version': 1, 'cn_holiday_years': [{'year': 2026, 'complete': True,
                           'closures': yushang_closures, **yushang_origin}], 'events': []}
        for yushang_day, yushang_imp in ((1, 1), (2, 4), (3, 5)):
            yushang_fixture['events'].append({'title': f'测试事件 {yushang_day}', 'market': 'hk', 'calendar_category': 'earnings',
                                         'event_type': 'event.earnings', 'symbol': '00700.HK', 'importance': yushang_imp,
                                         'scheduled_at': f'2026-10-{yushang_day:02d}T08:30:00Z', **yushang_origin})
        with tempfile.TemporaryDirectory() as yushang_dir:
            yushang_path = Path(yushang_dir) / 'fixture.json'
            yushang_path.write_text(json.dumps(yushang_fixture), encoding='utf-8')
            with patch.dict(os.environ, {'YUSHANG_CALENDAR_FILE': str(yushang_path), 'YUSHANG_CALENDAR_OFFLINE': '1'}):
                yushang_out = yushang_cal.yushang_calendar_request('market=hk&from_at=2026-10-01&to_at=2026-10-31'
                                                                 '&symbol=00700&sort=importance&limit=2')
                self.assertEqual(yushang_out['coverage']['local']['status'], 'ok')
                self.assertEqual([yushang_row['importance'] for yushang_row in yushang_out['items']], [4, 5])
                self.assertTrue(yushang_out['truncated'])
                yushang_q = 'market=cn&calendar_category=holiday&from_at=2026-01-02&to_at=2026-01-03'
                self.assertEqual(yushang_cal.yushang_calendar_request(yushang_q)['cn_holiday']['status'], 'ok')
                yushang_fixture['cn_holiday_years'][0]['complete'] = False
                yushang_path.write_text(json.dumps(yushang_fixture), encoding='utf-8')
                yushang_out = yushang_cal.yushang_calendar_request(yushang_q)
                self.assertEqual(yushang_out['coverage']['local']['status'], 'missing')
                self.assertEqual(yushang_out['cn_holiday']['status'], 'missing')

    def test_yushang_host_rules_cache_backoff_timeout(self):
        yushang_deadline = time.monotonic() + 4
        for yushang_url in ('https://example.com/calendar', 'http://www.sse.com.cn/disclosure/dealinstruc/closed/',
                            'https://www.stats.gov.cn/xxgk/sjfb/fbrcb/../../index.html',
                            'https://www.stats.gov.cn/xxgk/sjfb/fbrcb/202512/t20251224_1962137.html?why=1'):
            with self.subTest(url=yushang_url), self.assertRaises(RuntimeError):
                yushang_cal.yushang_fetch(yushang_url, 100, yushang_deadline)
        with patch.object(yushang_cal, 'yushang_transport', return_value=b'example') as yushang_transport:
            for _ in range(2):
                self.assertEqual(yushang_cal.yushang_fetch(yushang_cal.YUSHANG_SSE, 100, yushang_deadline), b'example')
            yushang_transport.assert_called_once()
        with self.assertRaisesRegex(RuntimeError, '预算'):
            yushang_cal.yushang_fetch(yushang_cal.YUSHANG_FF, 100, time.monotonic() - 1)
        yushang_headers = Message()
        yushang_headers['Retry-After'] = '120'
        with patch.object(yushang_cal, 'yushang_transport', side_effect=HTTPError(yushang_cal.YUSHANG_FF, 429, 'test', yushang_headers, None)) as yushang_transport:
            with self.assertRaisesRegex(RuntimeError, 'HTTP 429'):
                yushang_cal.yushang_fetch(yushang_cal.YUSHANG_FF, 100, yushang_deadline)
            with self.assertRaisesRegex(RuntimeError, '退避期'):
                yushang_cal.yushang_fetch(yushang_cal.YUSHANG_FF, 100, yushang_deadline)
            yushang_transport.assert_called_once()
        with patch.object(yushang_cal, 'yushang_transport', side_effect=http.client.IncompleteRead(b'x')):
            with self.assertRaisesRegex(RuntimeError, 'IncompleteRead'):
                yushang_cal.yushang_fetch(yushang_cal.YUSHANG_NBS, 100, yushang_deadline)

    def test_yushang_defaults_from_frontend_and_known_empty_market(self):
        yushang_now = datetime(2026, 12, 12, tzinfo=timezone.utc)
        yushang_empty = yushang_cal.yushang_query('', yushang_now)
        self.assertNotIn('market', yushang_empty)
        self.assertEqual(yushang_empty['to_at'].date(), date(2027, 1, 11))
        yushang_args = yushang_cal.yushang_query('market=CN&limit=60', yushang_now)
        self.assertEqual(yushang_args['market'], 'cn')
        self.assertEqual(yushang_args['from_at'].date(), date(2026, 12, 11))
        self.assertEqual(yushang_args['to_at'].date(), date(2027, 1, 11))
        yushang_out = yushang_cal.yushang_calendar_request('market=us&limit=60')
        self.assertEqual(yushang_out['items'], [])
        self.assertEqual(yushang_out['coverage']['requested_scope']['status'], 'missing')
        self.assertTrue(yushang_out['partial'])


if __name__ == '__main__':
    unittest.main()

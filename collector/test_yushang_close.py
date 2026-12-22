"""No network or collector instance: exercise the close contract against disposable SQLite files."""
import json
import os
import sqlite3
import sys
import tempfile
import threading
import unittest
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import yushang_calendar as yushang_cal
import yushang_close as yushang_close
from test_yushang_calendar import YUSHANG_SSE_SAMPLE


class YushangCloseTest(unittest.TestCase):
    def setUp(self):
        self.yushang_temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.yushang_temp.cleanup)
        self.yushang_db = Path(self.yushang_temp.name) / '临时 ? 测试.sqlite3'
        with closing(sqlite3.connect(self.yushang_db)):
            pass
        self.yushang_clock = datetime.fromisoformat('2026-12-15T07:00:00+00:00')
        self.yushang_mono = 1000.0
        self.yushang_paused = False
        self.yushang_stop = threading.Event()
        self.yushang_fetch = Mock(side_effect=self._yushang_payload)
        self.yushang_cal = Mock(side_effect=lambda yushang_day: [yushang_day.isoformat() for yushang_day in
                                      yushang_cal.yushang_sse(YUSHANG_SSE_SAMPLE).get(yushang_day.year, {})])
        self.yushang_worker = self._yushang_worker()
        self.yushang_guard = patch('socket.socket', side_effect=AssertionError('network forbidden'))
        self.yushang_guard.start()
        self.addCleanup(self.yushang_guard.stop)

    def _yushang_worker(self, **yushang_overrides):
        yushang_kwargs = dict(yushang_now=lambda: self.yushang_clock, yushang_monotonic=lambda: self.yushang_mono,
                             yushang_fetch=self.yushang_fetch, yushang_calendar=self.yushang_cal)
        return yushang_close.YushangClose(self.yushang_db, self.yushang_stop, lambda: self.yushang_paused,
                                          **{**yushang_kwargs, **yushang_overrides})

    def _yushang_payload(self, yushang_day, yushang_deadline):
        self.assertEqual(yushang_day, self.yushang_clock.astimezone(yushang_close.YUSHANG_BEIJING).date().isoformat())
        self.assertEqual(yushang_deadline, self.yushang_mono + 45)
        yushang_at = yushang_day + 'T15:00:00+08:00'
        yushang_scope = '测试沪深样本'
        yushang_pool = dict(source='测试行情源', scope=yushang_scope, as_of=None)
        return dict(trade_date=yushang_day, collected_at=self.yushang_clock.astimezone(timezone.utc).isoformat(),
                    indices=[dict(name='测试指数', code=yushang_code, price=100, pct=0, source='测试指数源', as_of=yushang_at)
                             for yushang_code in sorted(yushang_close.YUSHANG_INDEX_CODES)],
                    breadth=dict(adv=1, dec=2, flat=0, total=3, scope=yushang_scope, source='测试广度源', as_of=yushang_at, amount=0),
                    sectors=[dict(name='测试行业', code='T001', pct=0, source='测试行业源', as_of=yushang_at, proxy=None)],
                    sector_basis='industry', zt={**yushang_pool, 'total': 2, 'digest': 'a' * 64,
                    'leaders': [dict(code='000001', name='测试个股', lbc=2)]},
                    zb={**yushang_pool, 'total': 1, 'digest': 'b' * 64}, dt={**yushang_pool, 'total': 0, 'digest': 'c' * 64},
                    amount=0, amount_scope=yushang_scope, amount_source='测试成交源')

    def _yushang_advance(self, yushang_seconds):
        self.yushang_clock += timedelta(seconds=yushang_seconds)
        self.yushang_mono += yushang_seconds

    def _yushang_tick(self):
        return self.yushang_worker.yushang_tick()

    def _yushang_read(self, yushang_query='', **yushang_options):
        return yushang_close.yushang_close_request(self.yushang_db, yushang_query, yushang_now=self.yushang_clock,
                                                   **yushang_options)

    def _yushang_count_archives(self):
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn:
            return yushang_conn.execute('SELECT COUNT(*) FROM yushang_close_archive').fetchone()[0]

    def test_yushang_query_only_does_not_create_db_import_or_fetch(self):
        self.yushang_db = self.yushang_db.with_name('absent.sqlite3')
        with patch.dict(sys.modules, {'yushang_close_feed': None}):
            self.assertEqual(self._yushang_read()['status'], 'unavailable')
            self.assertEqual(self._yushang_read()['revision'], 0)
        self.assertFalse(self.yushang_db.exists())
        self.yushang_fetch.assert_not_called()
        self.yushang_cal.assert_not_called()

    def test_yushang_conflict_withdraws_prior_and_demands_two_new_observations(self):
        self.assertTrue(self._yushang_tick())
        self._yushang_advance(100)
        self.assertTrue(self._yushang_tick())
        yushang_before = self.yushang_clock
        self.assertIsNotNone(self._yushang_read()['zb_rate'])
        self._yushang_advance(1900)
        self.yushang_fetch.side_effect = lambda *args: {**self._yushang_payload(*args), 'zb': None,
            'pool_conflicts': {'zb':'limit_price', 'dt':'untrusted'}}
        self.assertTrue(self._yushang_tick())
        self.yushang_fetch.side_effect = self._yushang_payload
        for yushang_phase in (0, 1):
            if yushang_phase:
                self._yushang_advance(320)
                self.assertTrue(self._yushang_tick())
            yushang_observation = self._yushang_read()
            self.assertIsNone(yushang_observation['zb_rate'])
            self.assertIsNone(yushang_observation['zb'])
            self.assertEqual(yushang_observation['dt']['total'], 0)
            self.assertIn('涨停价', yushang_observation['issues'][0])
            self.assertNotIn('untrusted', str(yushang_observation))
        self._yushang_advance(100)
        self.assertTrue(self._yushang_tick())
        self.assertIsNotNone(self._yushang_read()['zb_rate'])
        self.assertNotIn('pool_conflicts', self._yushang_read())
        self.assertIsNotNone(self._yushang_read(yushang_cutoff=yushang_before)['zb_rate'])

    def test_yushang_date_query_strict_and_30_calendar_days(self):
        for yushang_query in ('date=2026-12-16', 'date=2026-11-15', 'date=2026-12-1', 'date=2026-02-30',
                              '?date=2026-12-15', 'date=2026-12-15#', 'date=2026-12-15&date=2026-12-15',
                              'date=', 'date', 'date=%FF', 'date=%', 'at=2026-12-15', 'date=20261215'):
            with self.subTest(query=yushang_query), self.assertRaises(ValueError):
                self._yushang_read(yushang_query)
        self.assertEqual(self._yushang_read('date=2026-11-16')['trade_date'], '2026-11-16')
        self.assertEqual(self._yushang_read('date=2026%2D12%2D15')['trade_date'], '2026-12-15')

    def test_yushang_close_cutoff_independent_of_os_zone_and_midnight(self):
        self.yushang_clock = datetime.fromisoformat('2026-12-14T23:59:59-07:00')
        self.assertEqual(self._yushang_read()['trade_date'], '2026-12-15')
        self.assertEqual(self._yushang_read()['status'], 'pending')
        self.assertFalse(self._yushang_tick())
        self.yushang_fetch.assert_not_called()
        self.yushang_cal.assert_not_called()
        self._yushang_advance(1)
        self.assertTrue(self._yushang_tick())
        yushang_as_of = self._yushang_read()['indices'][0]['as_of']
        self.assertEqual(datetime.fromisoformat(yushang_as_of), datetime.fromisoformat('2026-12-15T07:00:00+00:00'))
        self.yushang_clock = datetime.fromisoformat('2026-12-15T16:00:00+00:00')
        self.assertEqual(self._yushang_read()['trade_date'], '2026-12-16')
        self.assertEqual(self._yushang_read()['status'], 'pending')
        self.assertEqual(self._yushang_read('date=2026-12-15')['status'], 'partial')

    def test_yushang_weekend_holiday_and_unknown_not_assumed_open(self):
        for yushang_day, yushang_issue in (
                ('2026-10-07', '交易所休市'), ('2026-10-10', '周末休市'), ('2027-01-04', '交易日历待核验')):
            with self.subTest(day=yushang_day):
                self.yushang_clock = datetime.fromisoformat(yushang_day + 'T07:00:00+00:00')
                self.yushang_mono += 301
                self.assertFalse(self._yushang_tick())
                self.assertEqual(self._yushang_read()['status'], 'unavailable')
                self.assertIn(yushang_issue, self._yushang_read()['issues'][0])
        self.assertEqual(self.yushang_cal.call_count, 2)
        self.yushang_fetch.assert_not_called()

    def test_yushang_real_calendar_adapter_requires_complete_verified_year(self):
        self.yushang_worker = self._yushang_worker(yushang_calendar=yushang_close._yushang_calendar)
        self.yushang_clock = datetime.fromisoformat('2026-10-07T07:00:00+00:00')
        with patch.dict(os.environ, {'YUSHANG_CALENDAR_FILE': '', 'YUSHANG_CALENDAR_OFFLINE': '0'}), \
             patch.object(yushang_cal, 'yushang_fetch', return_value=YUSHANG_SSE_SAMPLE) as yushang_get:
            self.assertFalse(self._yushang_tick())
            self.assertEqual(self._yushang_read()['issues'], ['交易所休市'])
            self.yushang_clock = datetime.fromisoformat('2026-10-08T07:00:00+00:00')
            self.yushang_mono += 86_400
            self.assertTrue(self._yushang_tick())
            self.assertEqual(self._yushang_read()['status'], 'partial')
            self.assertEqual(yushang_get.call_count, 2)
            self.yushang_clock = datetime.fromisoformat('2027-01-04T07:00:00+00:00')
            self.yushang_mono += 86_400
            self.assertFalse(self._yushang_tick())
            self.assertIn('交易日历待核验', self._yushang_read()['issues'][0])
        self.yushang_fetch.assert_called_once()

    def test_yushang_collect_confirm_uses_wall_and_monotonic_and_preserves_zero(self):
        self.assertTrue(self._yushang_tick())
        yushang_first = self._yushang_read()
        self.assertEqual((yushang_first['status'], yushang_first['revision']), ('partial', 1))
        self.assertEqual(yushang_first['indices'][0]['pct'], 0)
        self.assertIsNone(yushang_first['zt'])
        self.assertEqual(yushang_first['amount'], 0)
        self._yushang_advance(75)
        self.assertFalse(self._yushang_tick())
        self.yushang_fetch.assert_called_once()
        self._yushang_advance(15)
        self.assertTrue(self._yushang_tick())
        yushang_out = self._yushang_read()
        self.assertEqual((yushang_out['status'], yushang_out['revision']), ('ready', 2))
        self.assertIsNone(yushang_out['dt']['as_of'])
        self.assertEqual(yushang_out['dt']['total'], 0)
        self.assertAlmostEqual(yushang_out['zb_rate'], 100 / 3)
        self.assertEqual(yushang_out['basis'], 'post_close')
        self.assertEqual(yushang_out['issues'], [])

    def test_yushang_partial_index_batches_fill_same_day_without_dropping_prior_codes(self):
        def yushang_split(*yushang_args):
            yushang_data = self._yushang_payload(*yushang_args)
            if self.yushang_fetch.call_count <= 2:
                yushang_data['indices'] = yushang_data['indices'][:2]
            else:
                yushang_data['indices'] = yushang_data['indices'][2:]
            return yushang_data
        self.yushang_fetch.side_effect = yushang_split
        self.assertTrue(self._yushang_tick())
        self._yushang_advance(90)
        self.assertTrue(self._yushang_tick())
        self.assertEqual(self._yushang_read()['status'], 'partial')
        self.assertIsNotNone(self._yushang_read()['zt'])
        self._yushang_advance(90)
        self.assertTrue(self._yushang_tick())
        self.assertEqual(self._yushang_read()['status'], 'ready')
        self.assertEqual(len(self._yushang_read()['indices']), 5)

    def test_yushang_both_empty_rates_undefined_and_zero_burst_valid(self):
        for yushang_zt in (0, 2):
            with self.subTest(zt=yushang_zt):
                def yushang_zero(*yushang_args):
                    yushang_data = self._yushang_payload(*yushang_args)
                    yushang_data['zt']['total'] = yushang_zt
                    if not yushang_zt:
                        yushang_data['zt']['leaders'] = []
                    yushang_data['zb']['total'] = 0
                    return yushang_data
                self.yushang_fetch.side_effect = yushang_zero
                self.assertTrue(self._yushang_tick())
                self._yushang_advance(90)
                self.assertTrue(self._yushang_tick())
                yushang_row = self._yushang_read()
                self.assertEqual(yushang_row['status'], 'ready')
                self.assertEqual(yushang_row['zb']['total'], 0)
                if yushang_zt:
                    self.assertEqual(yushang_row['zb_rate'], 0)
                else:
                    self.assertIsNone(yushang_row['zb_rate'])
                self._yushang_advance(86_400)

    def test_yushang_confirmed_pools_must_match_digest_source_scope_and_batch(self):
        def yushang_vary(*yushang_args):
            yushang_data = self._yushang_payload(*yushang_args)
            if self.yushang_fetch.call_count <= 2:
                yushang_data['zt'] = None  # two observations confirm zb in isolation
            if self.yushang_fetch.call_count in (3, 4):
                yushang_data['zb'] = None  # independently retained zb is not the same batch
            if self.yushang_fetch.call_count >= 5:
                yushang_data['zb']['scope'] = '互不相容口径'
            return yushang_data
        self.yushang_fetch.side_effect = yushang_vary
        for yushang_index in range(6):
            with self.subTest(batch=yushang_index):
                self.assertTrue(self._yushang_tick())
                yushang_row = self._yushang_read()
                self.assertEqual(yushang_row['status'], 'partial')
                self.assertIsNone(yushang_row['zb_rate'])
                if yushang_index in (3, 5):
                    self.assertIsNotNone(yushang_row['zt'])
                    self.assertIsNotNone(yushang_row['zb'])
                if yushang_index == 4:
                    self.assertIsNone(yushang_row['zb'])
                self._yushang_advance(90)

    def test_yushang_same_count_conflict_revokes_before_reconfirmation_and_preserves_cutoff(self):
        def yushang_corrected(*yushang_args):
            yushang_data = self._yushang_payload(*yushang_args)
            if self.yushang_fetch.call_count >= 3:
                yushang_data['zt']['digest'] = 'd' * 64
                yushang_data['zt']['leaders'][0]['lbc'] = 3
            if self.yushang_fetch.call_count == 4:
                yushang_data['zt']['source'] = '不同来源'
            return yushang_data
        self.yushang_fetch.side_effect = yushang_corrected
        self.assertTrue(self._yushang_tick())
        self._yushang_advance(90)
        self.assertTrue(self._yushang_tick())
        yushang_cutoff = self.yushang_clock
        self._yushang_advance(901)
        self.assertTrue(self._yushang_tick())
        yushang_revoked = self._yushang_read()
        self.assertIsNone(yushang_revoked['zt'])
        self.assertIsNone(yushang_revoked['zb_rate'])
        self.assertIsNotNone(yushang_revoked['zb'])
        self.assertEqual(self._yushang_read(yushang_cutoff=yushang_cutoff)['revision'], 2)
        self.assertEqual(self._yushang_read(yushang_cutoff=yushang_cutoff)['zt']['leaders'][0]['lbc'], 2)
        for yushang_index in range(2):
            self._yushang_advance(301)
            self.assertTrue(self._yushang_tick())
            self.assertIsNone(self._yushang_read()['zt'])
        self._yushang_advance(301)
        self.assertTrue(self._yushang_tick())
        self.assertEqual(self._yushang_read()['zt']['leaders'][0]['lbc'], 3)
        self.assertEqual(self._yushang_read()['status'], 'ready')

    def test_yushang_one_shot_mismatched_pools_never_expose_temporary_totals(self):
        def yushang_one_shot(*yushang_args):
            yushang_data = self._yushang_payload(*yushang_args)
            if self.yushang_fetch.call_count == 1:
                yushang_data['zb'] = None
            elif self.yushang_fetch.call_count == 2:
                yushang_data['zt'] = None
            return yushang_data
        self.yushang_fetch.side_effect = yushang_one_shot
        self.assertTrue(self._yushang_tick())
        self._yushang_advance(90)
        self.assertTrue(self._yushang_tick())
        self.assertIsNone(self._yushang_read()['zt'])
        self.assertIsNone(self._yushang_read()['zb'])
        self.assertEqual(self._yushang_read()['dt']['total'], 0)  # only dt had two matching batches
        self.assertEqual(self._yushang_count_archives(), 2)

    def test_yushang_missing_and_damaged_sections_dont_displace_good_values(self):
        self.assertTrue(self._yushang_tick())
        self._yushang_advance(90)
        self.assertTrue(self._yushang_tick())
        def yushang_bad(*yushang_args):
            yushang_data = self._yushang_payload(*yushang_args)
            yushang_data['indices'][0].update(pct=float('nan'), code='<script>')
            yushang_data['breadth']['adv'] = True
            yushang_data['sector_basis'] = 'etf'  # missing ETF proxy
            yushang_data['zt']['digest'] = 'bad digest'
            yushang_data['zb']['partial'] = True
            yushang_data['dt']['as_of'] = '2026-12-16T15:00:00+08:00'
            yushang_data['amount'] = -1
            yushang_data['unknown'] = {'should_not_be_persisted': True}
            return yushang_data
        yushang_before = self._yushang_read()
        self.yushang_fetch.side_effect = yushang_bad
        self._yushang_advance(901)
        self.assertTrue(self._yushang_tick())
        self.assertEqual(self._yushang_read(), yushang_before)
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            yushang_row = yushang_conn.execute('SELECT payload FROM yushang_close_archive WHERE revision=2').fetchone()
            yushang_corrupt = json.loads(yushang_row[0])
            yushang_corrupt['data']['zt']['total'] = '2'
            yushang_conn.execute('UPDATE yushang_close_archive SET payload=? WHERE revision=2', (json.dumps(yushang_corrupt),))
        self.assertIsNone(self._yushang_read()['zt'])
        self.assertIsNone(self._yushang_read()['zb_rate'])

    def test_yushang_wrong_day_or_future_or_premarket_payload_does_not_write(self):
        def yushang_bad(yushang_day, yushang_deadline):
            yushang_result = self._yushang_payload(yushang_day, yushang_deadline)
            yushang_replacements = [dict(trade_date='2026-12-14'), dict(collected_at='2026-12-15T23:00:00+08:00'),
                                   dict(collected_at='2026-12-15T14:59:59.1+08:00')]
            yushang_result.update(yushang_replacements[self.yushang_fetch.call_count - 1])
            return yushang_result
        self.yushang_fetch.side_effect = yushang_bad
        for yushang_index in range(3):
            self.assertFalse(self._yushang_tick())
            self.assertEqual(self._yushang_read()['status'], 'pending')
            self.assertEqual(self._yushang_count_archives(), 0)
            self._yushang_advance(90)

    def test_yushang_clock_rollback_and_wall_jump_do_not_turn_one_poll_into_two(self):
        self.assertTrue(self._yushang_tick())
        self.yushang_clock -= timedelta(seconds=1)
        self.yushang_mono += 90
        self.assertFalse(self._yushang_tick())
        self.yushang_clock += timedelta(seconds=1)
        self.assertFalse(self._yushang_tick())
        self.yushang_clock += timedelta(hours=1)
        self.assertTrue(self._yushang_tick())
        self.assertIsNone(self._yushang_read()['zt'])
        self.yushang_clock += timedelta(seconds=1801)
        self.assertFalse(self._yushang_tick())  # monotonic hasn't moved
        self.yushang_mono += 90
        self.assertTrue(self._yushang_tick())
        self.assertEqual(self._yushang_read()['status'], 'ready')

    def test_yushang_restart_keeps_archive_but_not_witness(self):
        self.assertTrue(self._yushang_tick())
        self.yushang_worker = self._yushang_worker()
        self.yushang_mono = 0.0
        self._yushang_advance(75)
        self.assertFalse(self._yushang_tick())
        self._yushang_advance(1)
        self.assertTrue(self._yushang_tick())
        self.assertEqual(self._yushang_read()['revision'], 1)
        self.assertIsNone(self._yushang_read()['zt'])
        self._yushang_advance(90)
        self.assertTrue(self._yushang_tick())
        self.assertEqual(self._yushang_read()['revision'], 2)
        self.yushang_worker = self._yushang_worker()
        self.assertFalse(self._yushang_tick())
        self.assertEqual(self._yushang_read()['status'], 'ready')
        self.assertEqual(self.yushang_cal.call_count, 1)

    def test_yushang_new_day_cannot_use_old_sample_and_late_boot_fills_same_day(self):
        self.yushang_clock = datetime.fromisoformat('2026-12-15T23:00:00+08:00')
        self.assertTrue(self._yushang_tick())
        self._yushang_advance(90)
        self.assertTrue(self._yushang_tick())
        yushang_old = self._yushang_read()
        self.assertEqual(yushang_old['status'], 'ready')
        self.yushang_clock = datetime.fromisoformat('2026-12-16T15:00:00+08:00')
        self.yushang_mono += 86_400
        self.assertEqual(self._yushang_read()['status'], 'unavailable')
        self.assertTrue(self._yushang_tick())
        self.assertEqual(self._yushang_read()['status'], 'partial')
        self.assertEqual(self._yushang_read('date=2026-12-15'), yushang_old)
        self.assertIsNone(self._yushang_read()['zt'])

    def test_yushang_late_boot_confirms_within_two_minutes_then_waits_thirty(self):
        self.yushang_clock = datetime.fromisoformat('2026-12-15T17:30:00+08:00')
        self.assertTrue(self._yushang_tick())
        self.assertEqual(self._yushang_read()['status'], 'partial')
        self._yushang_advance(75)
        self.assertFalse(self._yushang_tick())
        self._yushang_advance(15)
        self.assertTrue(self._yushang_tick())
        self.assertEqual(self._yushang_read()['status'], 'ready')
        self._yushang_advance(90)
        self.assertFalse(self._yushang_tick())
        self._yushang_advance(1711)
        self.assertTrue(self._yushang_tick())
        self.assertEqual(self._yushang_read()['status'], 'ready')

    def test_yushang_pause_and_stop_clear_witness_and_discard_inflight_data(self):
        self.yushang_paused = True
        self.assertFalse(self._yushang_tick())
        self.yushang_cal.assert_not_called()
        self.yushang_paused = False
        self.assertTrue(self._yushang_tick())
        def yushang_pause(*yushang_args):
            self.assertTrue(self.yushang_worker.busy)
            self.yushang_paused = True
            return self._yushang_payload(*yushang_args)
        self.yushang_fetch.side_effect = yushang_pause
        self._yushang_advance(90)
        self.assertFalse(self._yushang_tick())
        self.assertFalse(self.yushang_worker.busy)
        self.assertIsNone(self._yushang_read()['zt'])
        self.yushang_paused = False
        self.yushang_fetch.side_effect = self._yushang_payload
        self._yushang_advance(90)
        self.assertTrue(self._yushang_tick())
        self.assertIsNone(self._yushang_read()['zt'])
        self.yushang_stop.set()
        self._yushang_advance(90)
        self.assertFalse(self._yushang_tick())
        self.assertEqual(self.yushang_fetch.call_count, 3)
        self.assertFalse(self.yushang_worker.busy)
        with self.assertRaises(AttributeError):
            self.yushang_worker.busy = True

    def test_yushang_busy_covers_pause_check_and_sqlite_commit(self):
        yushang_statements = []
        yushang_busy_at_pause = []
        def yushang_pause_check():
            yushang_busy_at_pause.append(self.yushang_worker.busy)
            return self.yushang_paused
        def yushang_db_with_trace(yushang_path, yushang_mode):
            yushang_conn = yushang_real_db(yushang_path, yushang_mode)
            def yushang_trace(yushang_sql):
                if 'INSERT INTO yushang_close_archive' in yushang_sql or yushang_sql == 'COMMIT':
                    yushang_statements.append((yushang_sql, self.yushang_worker.busy))
            yushang_conn.set_trace_callback(yushang_trace)
            return yushang_conn
        self.yushang_worker.yushang_paused = yushang_pause_check
        yushang_real_db = yushang_close._yushang_db
        with patch.object(yushang_close, '_yushang_db', side_effect=yushang_db_with_trace):
            self.assertTrue(self._yushang_tick())
        self.assertTrue(yushang_busy_at_pause and all(yushang_busy_at_pause))
        self.assertTrue(any('INSERT INTO yushang_close_archive' in yushang_sql for yushang_sql, _ in yushang_statements))
        self.assertEqual(yushang_statements[-1], ('COMMIT', True))
        self.assertTrue(all(yushang_busy for _, yushang_busy in yushang_statements))
        self.assertFalse(self.yushang_worker.busy)

    def test_yushang_stop_inflight_and_cross_midnight_drop_uncommitted_sample(self):
        for yushang_stop in (False, True):
            def yushang_late(*yushang_args):
                yushang_result = self._yushang_payload(*yushang_args)
                if yushang_stop:
                    self.yushang_stop.set()
                else:
                    self._yushang_advance(2)
                return yushang_result
            self.yushang_fetch.side_effect = yushang_late
            self.yushang_clock = datetime.fromisoformat(('2026-12-16' if yushang_stop else '2026-12-15') + 'T23:59:59+08:00')
            self.yushang_mono += 86_400
            self.assertFalse(self._yushang_tick())
            self.assertEqual(self._yushang_count_archives(), 0)
            self.assertFalse(self.yushang_worker.busy)

    def test_yushang_lifecycle_grace_single_worker_and_lazy_import(self):
        yushang_worker = self._yushang_worker(yushang_fetch=yushang_close._yushang_fetch)
        yushang_slot = SimpleNamespace(yushang_fetch_close=self.yushang_fetch)
        yushang_first_tick = threading.Event()
        yushang_wait = self.yushang_stop.wait
        def yushang_on_wait(yushang_seconds):
            yushang_first_tick.set()
            return yushang_wait(yushang_seconds)
        self.yushang_stop.wait = yushang_on_wait
        def yushang_join():
            self.yushang_stop.set()
            if yushang_worker.yushang_thread is not None:
                yushang_worker.yushang_thread.join(2)
        self.addCleanup(yushang_join)
        with patch.dict(sys.modules, {'yushang_close_feed': yushang_slot}):
            self.assertTrue(yushang_worker.start())
            self.assertTrue(yushang_first_tick.wait(2))
            self.assertFalse(yushang_worker.start())
            self.assertFalse(self.yushang_worker.start())
            self.yushang_fetch.assert_not_called()
            self.yushang_cal.assert_not_called()
            self._yushang_advance(44)
            self.assertFalse(yushang_worker.yushang_tick())
            self.yushang_cal.assert_not_called()
            self._yushang_advance(1)
            self.assertTrue(yushang_worker.yushang_tick())
            self.yushang_fetch.assert_called_once()
        yushang_join()
        self.assertFalse(yushang_worker.yushang_thread.is_alive())
        self.assertFalse(yushang_worker.busy)
        self.assertFalse(self.yushang_worker.start())


if __name__ == '__main__':
    unittest.main()

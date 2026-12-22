"""Offline policy and snapshot tests against a disposable collector database."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from yushang_collector import _YUSHANG_JOIN, _yushang_iso, _yushang_matches, _yushang_public_item, yushang_init_db
from yushang_overviews import _YushangBucket
from yushang_shared import YushangShared


class TestYushangShared(unittest.TestCase):
    def setUp(self):
        yushang_temp = tempfile.TemporaryDirectory()
        self.addCleanup(yushang_temp.cleanup)
        self.yushang_path = Path(yushang_temp.name) / '共享 fixture #1.sqlite'
        yushang_init_db(self.yushang_path)
        self.yushang_now = datetime(2026, 10, 21, 12, 34, 56, 123456, tzinfo=timezone.utc)
        self.yushang_clock = self.enterContext(patch('yushang_shared.datetime')) if hasattr(self, 'enterContext') else None
        if self.yushang_clock is None:  # Python 3.10 support.
            yushang_patch = patch('yushang_shared.datetime')
            self.yushang_clock = yushang_patch.start()
            self.addCleanup(yushang_patch.stop)
        self.yushang_clock.now.return_value = self.yushang_now

    def yushang_add(self, yushang_db, yushang_seq, yushang_key, *, yushang_anchor=None,
                    yushang_age=timedelta(hours=1), yushang_title=None, yushang_unassigned=False):
        yushang_stamp = _yushang_iso(self.yushang_now - yushang_age)
        yushang_db.execute('INSERT INTO yushang_news VALUES (?, ?, ?, ?, ?, ?, ?)',
                           (yushang_seq, f'rss-{yushang_seq}', yushang_title or f'title-{yushang_seq}',
                            yushang_stamp, 'same-name', f'https://example.invalid/{yushang_seq}', 'article text'))
        if not yushang_unassigned:
            yushang_db.execute('INSERT INTO yushang_story_members VALUES (?, ?, ?, NULL)',
                               (yushang_seq, yushang_anchor or yushang_seq,
                                None if yushang_anchor else 'private matching profile'))
        if yushang_key is not None:
            yushang_db.execute('INSERT INTO yushang_provenance VALUES (?, ?, ?, ?)',
                               (yushang_seq, yushang_key, 'zh', _yushang_iso(self.yushang_now)))

    def test_yushang_mixed_story_search_detail_and_aggregate(self):
        with closing(sqlite3.connect(self.yushang_path)) as yushang_db, yushang_db:
            self.yushang_add(yushang_db, 1, 'private', yushang_title='private anchor title')
            self.yushang_add(yushang_db, 2, 'a', yushang_anchor=1)
            # First visible insertion wins, even when a later insert has an older publication.
            self.yushang_add(yushang_db, 3, 'b', yushang_anchor=1, yushang_age=timedelta(hours=2))
            self.yushang_add(yushang_db, 4, 'private', yushang_anchor=1)
            self.yushang_add(yushang_db, 5, 'private')
            self.yushang_add(yushang_db, 6, 'a', yushang_unassigned=True)
        with closing(YushangShared(self.yushang_path, ('a', 'b')).connect()) as yushang_db:
            self.assertEqual(yushang_db.execute('SELECT COUNT(*) FROM yushang_news').fetchone()[0], 3)
            yushang_rows = list(yushang_db.execute(_YUSHANG_JOIN + ' ORDER BY n.yushang_seq'))
            self.assertEqual([(r['yushang_id'], r['yushang_story_id'], r['yushang_story_title'], r['anchor'])
                              for r in yushang_rows], [('rss-2', 'rss-2', 'title-2', 2),
                                                      ('rss-3', 'rss-2', 'title-2', 2),
                                                      ('rss-6', 'rss-6', 'title-6', 6)])
            yushang_items = [_yushang_public_item(r, r['yushang_story_id'], r['yushang_story_title'])
                             for r in yushang_rows]
            self.assertFalse(any(_yushang_matches(r, {'q': 'private anchor title'}) for r in yushang_items))
            self.assertTrue(_yushang_matches(yushang_items[1], {'q': 'title-2'}))
            self.assertIsNone(yushang_db.execute(_YUSHANG_JOIN + ' WHERE n.yushang_id = ?', ('rss-1',)).fetchone())
            self.assertIsNone(yushang_db.execute(_YUSHANG_JOIN + ' WHERE s.yushang_id = ?', ('rss-1',)).fetchone())
            yushang_seed_sql = '''SELECT s.yushang_id FROM yushang_news n JOIN yushang_story_members m
                ON m.yushang_news_seq = n.yushang_seq JOIN yushang_news s ON s.yushang_seq = m.yushang_story_seq
                WHERE n.yushang_id = ?'''
            self.assertIsNone(yushang_db.execute(yushang_seed_sql, ('rss-1',)).fetchone())
            self.assertEqual(yushang_db.execute(yushang_seed_sql, ('rss-3',)).fetchone()[0], 'rss-2')
            self.assertEqual([tuple(r) for r in yushang_db.execute('''SELECT yushang_story_seq, COUNT(*)
                FROM yushang_story_members GROUP BY yushang_story_seq ORDER BY yushang_story_seq''')], [(2, 2), (6, 1)])
            self.assertEqual(yushang_db.execute('''SELECT count(*) FROM temp.yushang_story_members
                WHERE yushang_match_exact IS NOT NULL OR yushang_match_rewrite IS NOT NULL''').fetchone()[0], 0)
            yushang_bucket = _YushangBucket()
            for yushang_item in yushang_items:
                yushang_bucket.add(yushang_item, False)
            yushang_bucket_result = yushang_bucket.result('sector.new_energy')
            self.assertEqual(tuple(yushang_bucket_result[k] for k in
                                   ('news_count', 'cluster_count', 'top_story_id', 'top_story_title')),
                             (3, 2, 'rss-2', 'title-2'))
        with closing(sqlite3.connect(self.yushang_path)) as yushang_db:
            self.assertEqual(yushang_db.execute('SELECT COUNT(*) FROM yushang_news').fetchone()[0], 6)
            self.assertEqual(yushang_db.execute('SELECT yushang_story_seq FROM yushang_story_members '
                                                'WHERE yushang_news_seq = 2').fetchone()[0], 1)

    def test_yushang_revoke_repicks_anchor_for_new_request(self):
        with closing(sqlite3.connect(self.yushang_path)) as yushang_db, yushang_db:
            self.yushang_add(yushang_db, 1, 'a')
            self.yushang_add(yushang_db, 2, 'b', yushang_anchor=1)
        yushang_sql = 'SELECT yushang_news_seq, yushang_story_seq FROM yushang_story_members ORDER BY 1'
        with closing(YushangShared(self.yushang_path, ('a', 'b')).connect()) as yushang_before:
            with closing(YushangShared(self.yushang_path, ('b',)).connect()) as yushang_after:
                self.assertIsNot(yushang_before, yushang_after)
                self.assertEqual([tuple(r) for r in yushang_before.execute(yushang_sql)], [(1, 1), (2, 1)])
                self.assertEqual([tuple(r) for r in yushang_after.execute(yushang_sql)], [(2, 2)])
        with closing(YushangShared(self.yushang_path, ('',)).connect()) as yushang_db:
            self.assertIsNone(yushang_db.execute('SELECT 1 FROM yushang_news').fetchone())
            self.assertIsNone(yushang_db.execute('SELECT 1 FROM yushang_story_members').fetchone())

    def test_yushang_publication_window_and_exact_provenance(self):
        with closing(sqlite3.connect(self.yushang_path)) as yushang_db, yushang_db:
            self.yushang_add(yushang_db, 1, 'a', yushang_age=timedelta(days=30, microseconds=1))
            self.yushang_add(yushang_db, 2, 'a', yushang_anchor=1, yushang_age=timedelta(days=30))
            self.yushang_add(yushang_db, 3, 'a', yushang_age=timedelta(0))
            self.yushang_add(yushang_db, 4, 'a', yushang_age=timedelta(microseconds=-1))
            self.yushang_add(yushang_db, 5, None)
            self.yushang_add(yushang_db, 6, '')
            self.yushang_add(yushang_db, 7, 'A')
            self.yushang_add(yushang_db, 8, 'a ')
            self.yushang_add(yushang_db, 9, 'a\0suffix')
            self.yushang_add(yushang_db, 10, "p'\"?&=中文")
            self.yushang_add(yushang_db, 11, 'a')
            yushang_db.execute("UPDATE yushang_news SET yushang_published_at = '2026-10-20' WHERE yushang_seq = 11")
        yushang_keys = (k for k in ('a', "p'\"?&=中文", '', 'a'))
        with closing(YushangShared(self.yushang_path, yushang_keys).connect()) as yushang_db:
            self.assertEqual([tuple(r) for r in yushang_db.execute('''SELECT yushang_news_seq, yushang_story_seq
                FROM temp.yushang_story_members ORDER BY yushang_news_seq''')], [(2, 2), (3, 3), (10, 10)])

    def test_yushang_legacy_table_absence_fails_closed(self):
        with closing(sqlite3.connect(self.yushang_path)) as yushang_db, yushang_db:
            self.yushang_add(yushang_db, 1, None)
            yushang_db.execute('DROP TABLE yushang_provenance')
        with closing(YushangShared(self.yushang_path, ('a',)).connect()) as yushang_db:
            self.assertIsNone(yushang_db.execute('SELECT 1 FROM yushang_news').fetchone())
            self.assertIsNone(yushang_db.execute('SELECT 1 FROM yushang_story_members').fetchone())

    def test_yushang_wal_reader_keeps_same_read_snapshot(self):
        with closing(sqlite3.connect(self.yushang_path)) as yushang_writer:
            self.assertEqual(yushang_writer.execute('PRAGMA journal_mode = WAL').fetchone()[0], 'wal')
            with yushang_writer:
                self.yushang_add(yushang_writer, 1, 'a')
            yushang_scope = YushangShared(self.yushang_path, frozenset(('a',)))
            yushang_sql = 'SELECT n.yushang_id, t.ticker FROM yushang_news n LEFT JOIN yushang_news_tags t ON t.seq = n.yushang_seq ORDER BY 1'
            with closing(yushang_scope.connect()) as yushang_before:
                with yushang_writer:
                    self.yushang_add(yushang_writer, 2, 'a')
                    yushang_writer.execute("INSERT INTO yushang_news_tags (seq, ticker) VALUES (1, '600001')")
                self.assertTrue(yushang_before.in_transaction)
                self.assertEqual([tuple(r) for r in yushang_before.execute(yushang_sql)], [('rss-1', None)])
                with closing(yushang_scope.connect()) as yushang_after:
                    self.assertEqual([tuple(r) for r in yushang_after.execute(yushang_sql)], [('rss-1', '600001'), ('rss-2', None)])

    def test_yushang_scope_is_read_only_and_not_a_main_schema_fallback(self):
        with closing(sqlite3.connect(self.yushang_path)) as yushang_db, yushang_db:
            self.yushang_add(yushang_db, 1, 'a')
        with closing(YushangShared(self.yushang_path, ('a',)).connect()) as yushang_db:
            self.assertIs(yushang_db.row_factory, sqlite3.Row)
            self.assertEqual(yushang_db.execute('PRAGMA temp_store').fetchone()[0], 2)
            self.assertEqual(yushang_db.execute('PRAGMA query_only').fetchone()[0], 1)
            self.assertIsNotNone(yushang_db.execute("SELECT 1 FROM sqlite_temp_master WHERE type = 'view' AND name = 'yushang_news'").fetchone())
            for yushang_sql in ('DELETE FROM main.yushang_news', 'DROP VIEW temp.yushang_news',
                                'DELETE FROM temp.yushang_story_members', 'PRAGMA query_only = OFF',
                                'COMMIT', 'SELECT count(*) FROM main.yushang_news',
                                'SELECT * FROM main.yushang_story_members'):
                with self.subTest(sql=yushang_sql), self.assertRaises(sqlite3.DatabaseError):
                    yushang_db.execute(yushang_sql)
            self.assertEqual(yushang_db.execute('SELECT yushang_id FROM yushang_news').fetchone()['yushang_id'], 'rss-1')
        yushang_missing = self.yushang_path.with_name('missing.sqlite')
        with self.assertRaises(sqlite3.OperationalError):
            YushangShared(yushang_missing, ()).connect()
        self.assertFalse(yushang_missing.exists())

    def test_yushang_setup_error_closes_connection(self):
        yushang_raw = sqlite3.connect(self.yushang_path)
        with patch('yushang_shared.sqlite3.connect', return_value=yushang_raw), patch.object(
                YushangShared, '_yushang_project', side_effect=sqlite3.OperationalError('fixture error')):
            with self.assertRaisesRegex(sqlite3.OperationalError, 'fixture error'):
                YushangShared(self.yushang_path, ('a',)).connect()
        with self.assertRaises(sqlite3.ProgrammingError):
            yushang_raw.execute('SELECT 1')

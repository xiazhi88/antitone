"""Regression: previous SQLite schema, non-destructive backfill and conservative event assignment."""
import sqlite3
import tempfile
import unittest
from pathlib import Path
from datetime import timedelta
from yushang_collector import yushang_init_db, yushang_story, yushang_news
from yushang_stories import yushang_story_profile, yushang_story_time, yushang_story_match


class YushangStoryTests(unittest.TestCase):
    def test_migration_and_restart(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'old.sqlite3'
            titles = ['星海电子拟回购2亿元股份','快讯：星海电子拟回购2亿元股份','星海电子拟回购3亿元股份','星海电子已回购2亿元股份','星海电子拟增持2亿元股份','远山电子拟回购2亿元股份']
            with sqlite3.connect(path) as db:
                db.execute('PRAGMA application_id=0x59534E48')
                db.execute('CREATE TABLE yushang_news (yushang_seq INTEGER PRIMARY KEY,yushang_id TEXT NOT NULL UNIQUE,yushang_title TEXT NOT NULL,yushang_published_at TEXT NOT NULL,yushang_source_name TEXT NOT NULL,yushang_source_url TEXT NOT NULL,yushang_summary TEXT NOT NULL)')
                for i,title in enumerate(titles):
                    db.execute('INSERT INTO yushang_news VALUES (?,?,?,?,?,?,?)',(i+1,f'rss-test-{i}',title,f'2026-12-10T0{5-i}:00:00.000000Z',f'测试来源{i}',f'https://example.org/{i}','原文摘要'))
                before=db.execute('SELECT * FROM yushang_news ORDER BY yushang_seq').fetchall()
            for _ in range(2):
                yushang_init_db(path)
                rows=yushang_news(path,'limit=20')['items']; self.assertEqual(len(rows),6)
                self.assertEqual(len({r['story_id'] for r in rows}),5)
                story=yushang_story(path,'rss-test-1');self.assertEqual(story['id'],'rss-test-0');self.assertEqual(story['source_count'],2)
                self.assertEqual([r['id'] for r in story['items']],['rss-test-1','rss-test-0'])
                with sqlite3.connect(path) as db:self.assertEqual(db.execute('SELECT * FROM yushang_news ORDER BY yushang_seq').fetchall(),before)

    def test_distant_recurring_headline_stays_separate(self):
        dt=yushang_story_time('2026-12-10T00:00:00Z'); a=yushang_story_profile('星海电子拟回购2亿元股份','甲'); b=yushang_story_profile('快讯：星海电子拟回购2亿元股份','乙'); self.assertTrue(yushang_story_match(a,dt,b,dt));self.assertFalse(yushang_story_match(a,dt,b,dt+timedelta(days=4)))

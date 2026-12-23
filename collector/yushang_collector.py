"""Antitone local collector. Python standard library only."""
from __future__ import annotations

import argparse
import base64
import binascii
import dataclasses
import hashlib
import json
import logging
import os
import re
import signal
import sqlite3
import sys
import threading
from collections.abc import Callable
from contextlib import closing, contextmanager, nullcontext, ExitStack
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from yushang_access import yushang_bearer, yushang_key_init, yushang_key_scope, yushang_endpoint_allowed, yushang_lan_ip
from yushang_signals import yushang_signal_init, yushang_signal_ingest, yushang_signal_request, yushang_merchant_signal_request
from yushang_merchant import YushangMerchant, YushangMerchantError
from yushang_packs import yushang_fetch_pack
from yushang_data_platform import yushang_init_platform, yushang_mapping, yushang_parse_source
from yushang_rss import yushang_parse_iso_time, yushang_http_url, yushang_parse_feed, yushang_url_key
from yushang_stories import YUSHANG_STORY_WINDOW, yushang_story_match, yushang_story_profile, yushang_story_time
from yushang_supervisor import YUSHANG_DEFAULT_PORT


_YUSHANG_BIND = "127.0.0.1"
_YUSHANG_APP_ID = 0x59534E48
_YUSHANG_MAX_FEED = 4 * 1024 * 1024
_YUSHANG_STORY_ITEM_LIMIT = 200
_YUSHANG_STORY_PATH = re.compile(r"/v1/stories/([a-zA-Z0-9_-]{1,128})\Z")
_YUSHANG_LOOPBACK_ORIGIN = re.compile(r"(?:http|https)://(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?\Z")
_YUSHANG_LOG = logging.getLogger("antitone.collector")


@dataclasses.dataclass(frozen=True)
class YushangSource:
    yushang_name: str
    yushang_url: str | None
    yushang_file: Path | None
    yushang_base_url: str
    yushang_poll_seconds: int
    yushang_url_validator: Callable[[str], bool] | None = None
    yushang_pack_source: bool = False
    channel_id: str | None = None
    mapping: dict | None = None
    lang: str = 'auto'
    source_key: str = '' 


def channel_sources(keys):
    if not keys:
        return []
    from yushang_china import YUSHANG_CHANNELS
    if len(keys) != len(set(keys)) or any(k not in YUSHANG_CHANNELS for k in keys):
        raise ValueError('unsupported or duplicate channel')
    return [YushangSource(YUSHANG_CHANNELS[k]['name'], YUSHANG_CHANNELS[k]['url'], None, '',
                          max(60, int(YUSHANG_CHANNELS[k]['poll_seconds'])), channel_id=k, lang="zh", source_key=k) for k in keys]


def yushang_load_config(yushang_path: Path | None) -> list[YushangSource]:
    if yushang_path is None:
        return []
    yushang_path = yushang_path.resolve()
    yushang_root = json.loads(yushang_path.read_text(encoding="utf-8"))
    if not isinstance(yushang_root, dict) or set(yushang_root) != {"sources"} or not isinstance(yushang_root["sources"], list):
        raise ValueError('config must be an object containing a "sources" list')
    yushang_sources = []
    for yushang_entry in yushang_root["sources"]:
        if not isinstance(yushang_entry, dict) or set(yushang_entry) - {"name", "url", "file", "base_url", "poll_seconds", "adapter", "lang", "mapping"}:
            raise ValueError("source keys: name, url or file, optional base_url and poll_seconds")
        yushang_name = yushang_entry.get("name")
        if not isinstance(yushang_name, str) or not yushang_name.strip() or len(yushang_name) > 160 or not yushang_name.isprintable():
            raise ValueError("each source requires a printable name up to 160 characters")
        yushang_name = yushang_name.strip()
        if any(yushang_source.yushang_name == yushang_name for yushang_source in yushang_sources):
            raise ValueError("source names must be unique")
        if ("url" in yushang_entry) == ("file" in yushang_entry):
            raise ValueError("each source requires exactly one of url and file")
        yushang_url = yushang_entry.get("url")
        yushang_file = yushang_entry.get("file")
        yushang_base_url = yushang_entry.get("base_url", "")
        if "url" in yushang_entry and (not isinstance(yushang_url, str) or not yushang_http_url(yushang_url) or "base_url" in yushang_entry):
            raise ValueError("remote source requires an HTTP(S) URL without credentials or base_url")
        if "file" in yushang_entry and (not isinstance(yushang_file, str) or not yushang_file.strip()):
            raise ValueError("file must be a non-empty path")
        if "base_url" in yushang_entry and (not isinstance(yushang_base_url, str) or not yushang_http_url(yushang_base_url)):
            raise ValueError("base_url must be an HTTP(S) URL without credentials")
        yushang_poll_seconds = yushang_entry.get("poll_seconds", 300)
        if type(yushang_poll_seconds) is not int or not 1 <= yushang_poll_seconds <= 86400:
            raise ValueError("poll_seconds must be an integer within 1..86400")
        yushang_adapter=yushang_entry.get('adapter','rss')
        yushang_lang=yushang_entry.get('lang','auto')
        if yushang_adapter not in ('rss','json') or yushang_lang not in ('auto','zh','en'):
            raise ValueError('unsupported adapter or language')
        if yushang_adapter=='rss' and 'mapping' in yushang_entry:raise ValueError('only json supports mapping')
        yushang_map=yushang_mapping(yushang_entry.get('mapping')) if yushang_adapter=='json' else None
        yushang_sources.append(YushangSource(yushang_name, yushang_url,
                                             yushang_path.parent / yushang_file if yushang_file is not None else None,
                                             yushang_base_url, yushang_poll_seconds, mapping=yushang_map,lang=yushang_lang))
    return yushang_sources


class _YushangRedirects(HTTPRedirectHandler):
    def __init__(self, yushang_validator: Callable[[str], bool]):
        self.yushang_validator = yushang_validator

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not self.yushang_validator(newurl):
            raise ValueError("invalid feed redirect target")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _yushang_fetch(yushang_source: YushangSource) -> tuple[bytes, str]:
    if yushang_source.yushang_file is not None:
        with yushang_source.yushang_file.open("rb") as yushang_stream:
            yushang_data = yushang_stream.read(_YUSHANG_MAX_FEED + 1)
        yushang_base = yushang_source.yushang_base_url
    else:
        yushang_headers = {
            "User-Agent": "Antitone-Local-Collector/0.1",
            "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.1",
        }
        if yushang_source.mapping is not None:
            yushang_headers['Accept']='application/json, */*;q=0.1'
        if yushang_source.yushang_pack_source:
            yushang_data, yushang_base = yushang_fetch_pack(yushang_source.yushang_url, _YUSHANG_MAX_FEED, yushang_headers)
        else:
            yushang_request = Request(yushang_source.yushang_url, headers=yushang_headers)
            yushang_opener = build_opener(ProxyHandler({}), _YushangRedirects(
                yushang_source.yushang_url_validator or yushang_http_url))
            with yushang_opener.open(yushang_request, timeout=12) as yushang_stream:
                yushang_base = yushang_stream.geturl()
                yushang_data = yushang_stream.read(_YUSHANG_MAX_FEED + 1)
    if len(yushang_data) > _YUSHANG_MAX_FEED:
        raise ValueError("feed exceeds 4 MiB")
    return yushang_data, yushang_base


def _yushang_iso(yushang_time: datetime) -> str:
    return yushang_time.astimezone(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def yushang_db(yushang_path: Path, *, yushang_read_only: bool = False) -> sqlite3.Connection:
    if yushang_read_only:
        yushang_conn = sqlite3.connect(yushang_path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)
    else:
        yushang_conn = sqlite3.connect(yushang_path, timeout=5)
    yushang_conn.row_factory = sqlite3.Row
    yushang_conn.execute("PRAGMA foreign_keys = ON")
    return yushang_conn


def _yushang_check_db_owner(yushang_conn: sqlite3.Connection) -> int:
    yushang_app_id = yushang_conn.execute("PRAGMA application_id").fetchone()[0]
    if yushang_app_id != _YUSHANG_APP_ID and (yushang_app_id != 0 or yushang_conn.execute(
            "SELECT 1 FROM sqlite_master LIMIT 1").fetchone() is not None):
        raise ValueError("database belongs to another application; specify a new SQLite file")
    return yushang_app_id


def yushang_init_db(yushang_path: Path) -> None:
    yushang_path.parent.mkdir(parents=True, exist_ok=True)
    with closing(yushang_db(yushang_path)) as yushang_conn, yushang_conn:
        yushang_conn.execute("BEGIN IMMEDIATE")
        yushang_app_id = _yushang_check_db_owner(yushang_conn)
        if yushang_app_id == _YUSHANG_APP_ID and yushang_conn.execute("""SELECT 1 FROM sqlite_master
                WHERE type = 'table' AND name = 'yushang_news'""").fetchone() is None:
            raise ValueError("unsupported local collector schema")
        yushang_conn.execute("""CREATE TABLE IF NOT EXISTS yushang_news (
            yushang_seq INTEGER PRIMARY KEY,
            yushang_id TEXT NOT NULL UNIQUE,
            yushang_title TEXT NOT NULL,
            yushang_published_at TEXT NOT NULL,
            yushang_source_name TEXT NOT NULL,
            yushang_source_url TEXT NOT NULL,
            yushang_summary TEXT NOT NULL
        )""")
        yushang_conn.execute("""CREATE INDEX IF NOT EXISTS yushang_news_order
            ON yushang_news (yushang_published_at DESC, yushang_seq DESC)""")
        yushang_columns = tuple(yushang_column["name"] for yushang_column in
                                 yushang_conn.execute("PRAGMA table_info(yushang_news)"))
        if yushang_columns != ("yushang_seq", "yushang_id", "yushang_title", "yushang_published_at",
                                "yushang_source_name", "yushang_source_url", "yushang_summary"):
            raise ValueError("unsupported local collector schema")
        # News rows are never rewritten. A story is anchored on its first inserted article;
        # each article has exactly one membership and each reported id remains a valid lookup.
        yushang_conn.execute("""CREATE TABLE IF NOT EXISTS yushang_story_members (
            yushang_news_seq INTEGER PRIMARY KEY REFERENCES yushang_news(yushang_seq),
            yushang_story_seq INTEGER NOT NULL REFERENCES yushang_news(yushang_seq),
            yushang_match_exact TEXT,
            yushang_match_rewrite TEXT,
            CHECK (yushang_news_seq = yushang_story_seq OR
                   (yushang_match_exact IS NULL AND yushang_match_rewrite IS NULL))
        )""")
        yushang_conn.execute("""CREATE INDEX IF NOT EXISTS yushang_story_items
            ON yushang_story_members (yushang_story_seq)""")
        yushang_conn.execute("""CREATE INDEX IF NOT EXISTS yushang_story_exact
            ON yushang_story_members (yushang_match_exact) WHERE yushang_match_exact IS NOT NULL""")
        yushang_conn.execute("""CREATE INDEX IF NOT EXISTS yushang_story_rewrite
            ON yushang_story_members (yushang_match_rewrite) WHERE yushang_match_rewrite IS NOT NULL""")
        yushang_conn.execute(f"PRAGMA application_id = {_YUSHANG_APP_ID}")
        # Keep migration idempotent, transactional, and bounded in working memory.
        yushang_conn.execute("""CREATE TABLE IF NOT EXISTS yushang_news_tags (
            seq INTEGER PRIMARY KEY REFERENCES yushang_news(yushang_seq),ticker TEXT,market TEXT,sector TEXT)""")
        yushang_conn.execute('CREATE INDEX IF NOT EXISTS yushang_by_ticker ON yushang_news_tags(ticker)')
        yushang_key_init(yushang_conn)
        yushang_signal_init(yushang_conn)
        from yushang_ai import yushang_ai_init
        yushang_ai_init(yushang_conn)
        yushang_init_platform(yushang_conn)
        yushang_after = 0
        while True:
            yushang_rows = yushang_conn.execute("""SELECT n.* FROM yushang_news AS n
                WHERE n.yushang_seq > ? AND NOT EXISTS (SELECT 1 FROM yushang_story_members AS m
                    WHERE m.yushang_news_seq = n.yushang_seq)
                ORDER BY n.yushang_seq LIMIT 256""", (yushang_after,)).fetchall()
            if not yushang_rows:
                break
            for yushang_row in yushang_rows:
                _yushang_assign_story(yushang_conn, yushang_row)
            yushang_after = yushang_rows[-1]["yushang_seq"]


def _yushang_story_boundary(yushang_date: datetime, *, yushang_future: bool) -> str:
    try:
        return _yushang_iso(yushang_date + (YUSHANG_STORY_WINDOW if yushang_future else -YUSHANG_STORY_WINDOW))
    except OverflowError:
        return _yushang_iso((datetime.max if yushang_future else datetime.min).replace(tzinfo=timezone.utc))


def _yushang_assign_story(yushang_conn: sqlite3.Connection, yushang_row: sqlite3.Row) -> None:
    """Caller holds SQLite's writer lock for both article insert and assignment."""
    yushang_seq = yushang_row["yushang_seq"]
    yushang_profile = yushang_story_profile(yushang_row["yushang_title"], yushang_row["yushang_source_name"])
    yushang_time = yushang_story_time(yushang_row["yushang_published_at"])
    yushang_matches = []
    if yushang_profile.yushang_exact or yushang_profile.yushang_rewrite:
        yushang_candidates = yushang_conn.execute("""SELECT n.* FROM yushang_story_members AS m
            JOIN yushang_news AS n ON n.yushang_seq = m.yushang_story_seq
            WHERE (m.yushang_match_exact = ? OR m.yushang_match_rewrite = ?)
              AND n.yushang_published_at BETWEEN ? AND ?""",
            (yushang_profile.yushang_exact, yushang_profile.yushang_rewrite,
             _yushang_story_boundary(yushang_time, yushang_future=False),
             _yushang_story_boundary(yushang_time, yushang_future=True)))
        for yushang_seed in yushang_candidates:
            yushang_seed_seq = yushang_seed["yushang_seq"]
            yushang_score = yushang_story_match(
                yushang_profile, yushang_time,
                yushang_story_profile(yushang_seed["yushang_title"], yushang_seed["yushang_source_name"]),
                yushang_story_time(yushang_seed["yushang_published_at"]))
            if not yushang_score:
                continue
            # Complete linkage: an unmarked seed cannot bridge conflicting codes,
            # and an in-window seed cannot bridge two out-of-window reports.
            yushang_members = yushang_conn.execute("""SELECT n.* FROM yushang_story_members AS m
                JOIN yushang_news AS n ON n.yushang_seq = m.yushang_news_seq
                WHERE m.yushang_story_seq = ? AND m.yushang_news_seq <> ?""",
                (yushang_seed_seq, yushang_seed_seq))
            with closing(yushang_members):
                for yushang_member in yushang_members:
                    yushang_score = min(yushang_score, yushang_story_match(
                        yushang_profile, yushang_time,
                        yushang_story_profile(yushang_member["yushang_title"], yushang_member["yushang_source_name"]),
                        yushang_story_time(yushang_member["yushang_published_at"])))
                    if not yushang_score:
                        break
            if yushang_score:
                yushang_matches.append((yushang_score, yushang_seed_seq))
    yushang_matches.sort(reverse=True)
    yushang_story_seq = (yushang_matches[0][1] if yushang_matches and
                         (len(yushang_matches) == 1 or yushang_matches[0][0] > yushang_matches[1][0]) else yushang_seq)
    yushang_conn.execute("""INSERT INTO yushang_story_members
        (yushang_news_seq, yushang_story_seq, yushang_match_exact, yushang_match_rewrite) VALUES (?, ?, ?, ?)""",
        (yushang_seq, yushang_story_seq,
         yushang_profile.yushang_exact if yushang_seq == yushang_story_seq else None,
         yushang_profile.yushang_rewrite if yushang_seq == yushang_story_seq else None))


def yushang_collect(yushang_path: Path, yushang_source: YushangSource, *,
                    yushang_commit_guard=None, yushang_report_latest=False, yushang_merchant=False, yushang_insertions=None) -> dict | None:
    if yushang_source.channel_id:
        from yushang_china import yushang_collect_channel
        yushang_items = yushang_collect_channel(yushang_source.channel_id)
    else:
        yushang_data, yushang_base = _yushang_fetch(yushang_source)
        yushang_items = yushang_parse_source(yushang_data, yushang_base, yushang_source.mapping)
    with (yushang_commit_guard() if yushang_commit_guard else nullcontext(True)) as yushang_commit:
        if yushang_commit:
            yushang_result = _yushang_store(yushang_path, yushang_source, yushang_items, yushang_merchant=yushang_merchant, yushang_insertions=yushang_insertions)
            if yushang_report_latest:
                # Use the current response, not same-name subscriptions from older packs.
                yushang_latest = max((yushang_row.yushang_epoch for yushang_row in yushang_items
                                      if yushang_row.yushang_link and yushang_row.yushang_title and yushang_row.yushang_epoch), default=None)
                if yushang_latest:
                    yushang_result['latest_article'] = _yushang_iso(yushang_latest)
            return yushang_result
    return None


def _yushang_store(yushang_path, yushang_source, yushang_items, *, yushang_merchant=False, yushang_insertions=None) -> dict:
    yushang_inserted, yushang_skipped = 0, 0
    with closing(yushang_db(yushang_path)) as yushang_conn, yushang_conn:
        yushang_conn.execute("BEGIN IMMEDIATE")
        if _yushang_check_db_owner(yushang_conn) != _YUSHANG_APP_ID:
            raise ValueError("collector database must be initialized before collection")
        for yushang_item in yushang_items:
            if not yushang_item.yushang_link or not yushang_item.yushang_title or yushang_item.yushang_epoch is None:
                yushang_skipped += 1
                continue
            yushang_id = "rss-" + hashlib.sha256(yushang_url_key(yushang_item.yushang_link).encode()).hexdigest()
            yushang_cur = yushang_conn.execute("""INSERT INTO yushang_news
                (yushang_id, yushang_title, yushang_published_at, yushang_source_name, yushang_source_url, yushang_summary)
                VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(yushang_id) DO NOTHING""",
                (yushang_id, yushang_item.yushang_title[:990], _yushang_iso(yushang_item.yushang_epoch),
                 yushang_source.yushang_name, yushang_item.yushang_link, yushang_item.yushang_body[:10000]))
            if yushang_cur.rowcount:
                yushang_row = yushang_conn.execute("SELECT * FROM yushang_news WHERE yushang_seq = ?",
                                                  (yushang_cur.lastrowid,)).fetchone()
                _yushang_assign_story(yushang_conn, yushang_row)
                yushang_lang=yushang_source.lang
                if yushang_lang=='auto':
                    # Script detection is a hint only. Avoid treating numeric or ambiguous headlines as English.
                    yushang_lang='unknown'
                    if re.search(r'[\u4e00-\u9fff]{2}',yushang_item.yushang_title) and not re.search(r'[\u3040-\u30ff]',yushang_item.yushang_title):yushang_lang='zh'
                    elif yushang_item.yushang_title.isascii() and len(re.findall('[A-Za-z]{2,}',yushang_item.yushang_title))>=3:yushang_lang='en'
                yushang_conn.execute('INSERT INTO yushang_provenance VALUES (?,?,?,?)',(
                    yushang_cur.lastrowid,yushang_source.source_key,yushang_lang,_yushang_iso(datetime.now(timezone.utc))))
                if yushang_source.channel_id:
                    from yushang_china import yushang_channel_meta
                    hints=yushang_channel_meta(yushang_source.yushang_name,yushang_item.yushang_title,yushang_item.yushang_link)
                    code=yushang_item.yushang_author if yushang_source.channel_id=='cninfo' and re.fullmatch(r'[0-9]{6}',yushang_item.yushang_author or '') else None
                    yushang_conn.execute('INSERT INTO yushang_news_tags VALUES (?,?,?,?)', (yushang_cur.lastrowid,code,
                        (hints.get('markets') or [None])[0], (hints.get('sectors') or [None])[0]))
                    yushang_row=yushang_conn.execute('SELECT n.*,t.ticker FROM yushang_news n LEFT JOIN yushang_news_tags t ON t.seq=n.yushang_seq WHERE n.yushang_seq=?',(yushang_cur.lastrowid,)).fetchone()
                yushang_conn.execute('SAVEPOINT alert_evaluation')
                try:
                    story=yushang_conn.execute('SELECT s.yushang_id, s.yushang_title FROM yushang_story_members AS m JOIN yushang_news AS s ON s.yushang_seq=m.yushang_story_seq WHERE m.yushang_news_seq=?',(yushang_cur.lastrowid,)).fetchone()
                    yushang_signal_ingest(yushang_conn, _yushang_public_item(yushang_row, story[0], story[1]), yushang_merchant=yushang_merchant)
                except Exception as alert_error:
                    yushang_conn.execute('ROLLBACK TO alert_evaluation')
                    _YUSHANG_LOG.warning('alert evaluation skipped: %s',type(alert_error).__name__)
                finally:
                    yushang_conn.execute('RELEASE alert_evaluation')
                if yushang_insertions is not None:yushang_insertions.append(yushang_id)
                yushang_inserted += 1
    return {"inserted": yushang_inserted, "duplicates": len(yushang_items) - yushang_inserted - yushang_skipped,
            "skipped": yushang_skipped}


def _yushang_read_source(yushang_path: Path, yushang_source: YushangSource, yushang_commit_guard=None, *, yushang_merchant=False, yushang_notify=None) -> dict | None:
    try:
        yushang_insertions = [] if yushang_notify else None
        yushang_result = yushang_collect(yushang_path, yushang_source, yushang_commit_guard=yushang_commit_guard,
                                      yushang_report_latest=True, yushang_merchant=yushang_merchant, yushang_insertions=yushang_insertions)
        if yushang_insertions and yushang_result is not None:yushang_notify(yushang_insertions)
        if yushang_result is None:
            return None
        return {"status": "ok", **yushang_result}
    except Exception as yushang_exc:
        # Do not expose local paths or URLs in logs or on /healthz.
        _YUSHANG_LOG.warning("feed %r failed: %s", yushang_source.yushang_name, type(yushang_exc).__name__)
        return {"status": "error", "error": type(yushang_exc).__name__}


def _yushang_parse_filter(yushang_value: str) -> str:
    try:
        if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-][0-9]{2}:[0-9]{2})", yushang_value) is None:
            raise ValueError()
        return _yushang_iso(yushang_parse_iso_time(yushang_value))
    except (TypeError, ValueError, OverflowError) as yushang_exc:
        raise ValueError("published_from must be RFC3339 with a timezone") from yushang_exc


def _yushang_encode_cursor(yushang_floor: str | None, yushang_snapshot: int, yushang_row: sqlite3.Row, yushang_filters="") -> str:
    yushang_payload = json.dumps([1, yushang_floor, yushang_snapshot, yushang_row["yushang_published_at"],
                                  yushang_row["yushang_seq"]] + ([yushang_filters] if yushang_filters else []), separators=(",", ":"))
    return base64.urlsafe_b64encode(yushang_payload.encode()).decode().rstrip("=")


def _yushang_decode_cursor(yushang_token: str, yushang_filters="") -> tuple[str | None, int, str, int]:
    try:
        if re.fullmatch(r"[A-Za-z0-9_-]{1,320}", yushang_token) is None:
            raise ValueError()
        yushang_data = json.loads(base64.b64decode(yushang_token + "=" * (-len(yushang_token) % 4),
                                                   altchars=b"-_", validate=True))
        if yushang_filters:
            if not isinstance(yushang_data, list) or len(yushang_data) != 6 or yushang_data.pop() != yushang_filters:
                raise ValueError()
        if not isinstance(yushang_data, list) or len(yushang_data) != 5:
            raise ValueError()
        yushang_version, yushang_floor, yushang_snapshot, yushang_boundary, yushang_seq = yushang_data
        if (type(yushang_version) is not int or yushang_version != 1 or type(yushang_snapshot) is not int or
                type(yushang_seq) is not int or not 0 < yushang_seq <= yushang_snapshot <= 2**63 - 1 or
                (yushang_floor is not None and _yushang_parse_filter(yushang_floor) != yushang_floor) or
                _yushang_parse_filter(yushang_boundary) != yushang_boundary or
                (yushang_floor is not None and yushang_boundary < yushang_floor)):
            raise ValueError()
        return yushang_floor, yushang_snapshot, yushang_boundary, yushang_seq
    except (TypeError, ValueError, UnicodeError, binascii.Error, RecursionError) as yushang_exc:
        raise ValueError("invalid cursor") from yushang_exc


def _yushang_public_item(yushang_row: sqlite3.Row, yushang_story_id: str, yushang_story_title: str) -> dict:
    import yushang_china as china
    label=yushang_row['yushang_source_name']
    enrich=getattr(china,'yushang_channel_meta',None)
    meta=enrich(label,yushang_row['yushang_title'],yushang_row['yushang_source_url']) if enrich else {}
    if 'ticker' in yushang_row.keys() and yushang_row['ticker']:
        meta = {**(meta or {}), 'tickers':[yushang_row['ticker']]}
    meta=dict(meta or {})
    if 'ai_json' in yushang_row.keys() and yushang_row['ai_json']:
        yushang_apply_ai(meta, json.loads(yushang_row['ai_json']))
    from yushang_enrichment import yushang_enrich
    yushang_item = {**{k:v for k,v in (meta or {}).items() if k in {'markets','sectors','tickers','event_type','importance','sentiment','confidence','direction_confidence','ai_summary','ai_tickers','ai_sectors','keywords','annotation_source','ai_annotation','source_tickers','source_sectors'}},
            "id": yushang_row["yushang_id"], "title": yushang_row["yushang_title"],
            "published_at": yushang_row["yushang_published_at"], "story_id": yushang_story_id,
            "story_title": yushang_story_title, "summary": yushang_row["yushang_summary"],
            "source": {"name": yushang_row["yushang_source_name"], "url": yushang_row["yushang_source_url"]}}

    if 'annotated_at' in yushang_row.keys() and yushang_row['annotated_at']:
        yushang_item['annotated_at'] = yushang_row['annotated_at']
    yushang_job = yushang_row['job_status'] if 'job_status' in yushang_row.keys() else None
    yushang_item['pending_annotation'] = yushang_job in ('pending','running') and not meta.get('annotation_source')
    yushang_item['annotation_status'] = 'done' if meta.get('annotation_source') else (yushang_job or 'missing')
    return yushang_enrich(yushang_item)


def yushang_apply_ai(meta, result):
    # Never accept a suggested title, source URL, publication time or story ID from a model.
    meta.update({k:result[k] for k in ('importance','sentiment','confidence','direction_confidence','keywords') if k in result})
    meta['ai_summary']=result.get('summary','')
    meta['annotation_source']='collector_ai'
    # Keep v3 in its own namespace: model suggestions never replace source-provided facts.
    if result.get('schema_version') == 3:
        meta['ai_annotation'] = {k: v for k, v in result.items()
                                 if k not in ('summary', 'tickers', 'sectors', 'keywords', 'importance', 'sentiment')}
    for key in ('tickers','sectors'):
        values=[v for v in result.get(key,[]) if isinstance(v,str) and (key!='tickers' or re.fullmatch('[0-9]{6}',v))]
        meta['source_'+key]=list(meta.get(key,[]))
        meta['ai_'+key]=values
        meta[key]=list(dict.fromkeys([*meta.get(key,[]),*values]))


# The same projection feeds lists, details, stories, alerts and window aggregates.
_YUSHANG_JOIN = """SELECT n.*, a.result AS ai_json,a.at AS annotated_at,t.ticker,s.yushang_id AS yushang_story_id,
        COALESCE(p.lang,'unknown') AS lang,p.source_key AS push_source,m.yushang_story_seq AS anchor,
        s.yushang_title AS yushang_story_title,j.yushang_status AS job_status
    FROM yushang_news n JOIN yushang_story_members m ON m.yushang_news_seq=n.yushang_seq
    JOIN yushang_news s ON s.yushang_seq=m.yushang_story_seq
    LEFT JOIN yushang_news_tags t ON t.seq=n.yushang_seq
    LEFT JOIN yushang_provenance p ON p.seq=n.yushang_seq
    LEFT JOIN yushang_ai_results a ON a.news_id=n.yushang_id
    LEFT JOIN yushang_ai_jobs j ON j.yushang_news_id=n.yushang_id"""
_YUSHANG_ORDER = ' ORDER BY n.yushang_published_at DESC, n.yushang_seq DESC'
_YUSHANG_CLASS_FILTERS = {'sector','theme','topic','event_type','market','impact_relation','entity',
                          'min_importance','story_id','classification_status','origin_market','q'}


def _yushang_filters(yushang_params):
    yushang_rules={k:v[0].strip() for k,v in yushang_params.items() if k in _YUSHANG_CLASS_FILTERS}
    for k,v in yushang_rules.items():
        if not v or len(v)>128 or not v.isprintable():raise ValueError('invalid '+k)
        if k=='min_importance' and not re.fullmatch('[1-5]',v):raise ValueError('min_importance must be 1..5')
        if k=='impact_relation' and v not in ('direct','spillover'):raise ValueError('invalid impact_relation')
        if k=='classification_status' and v not in ('classified','unclassified','non_finance','unannotated'):
            raise ValueError('invalid classification_status')
        if k in ('topic','theme','event_type','market','origin_market','story_id') and not re.fullmatch(r'[A-Za-z0-9_.-]+',v):
            raise ValueError('invalid '+k)
        if k=='sector' and not re.fullmatch(r'[\w. -]{1,80}',v):raise ValueError('invalid sector')
        if k=='q' and len(v)>100:raise ValueError('invalid keyword')
        if k in ('market','origin_market'):
            yushang_rules[k]={c:'market.'+c+'_equity' for c in ('cn','hk','us')}.get(v.lower(),v)
    return yushang_rules


def _yushang_matches(yushang_item, yushang_rules):
    # Validate membership after calibration, before applying LIMIT. A rejected theme
    # or raw score must never leak back in through a JSON-only SQL filter.
    for k,v in yushang_rules.items():
        if k=='sector':
            if v not in yushang_item.get('sector_codes',[]) and v not in yushang_item.get('sectors',[]):return False
        elif k in ('topic','theme'):
            if v not in yushang_item.get(k+'_codes',[]):return False
        elif k=='entity':
            if not any(v.casefold()==str(e).casefold() for e in yushang_item.get('entities',[])):return False
        elif k=='min_importance':
            if (yushang_item.get('importance') or 0)<int(v):return False
        elif k=='q':
            yushang_text=[yushang_item.get(f) for f in ('title','summary','title_zh','ai_summary','story_title')]
            yushang_text.extend(yushang_item.get('keywords') or [])
            yushang_text.extend(yushang_item.get('entities') or [])
            if not any(v.casefold() in str(t).casefold() for t in yushang_text if t):return False
        elif k=='impact_relation':
            if not any(rel==v and yushang_rules.get('market',code)==code for code,rel in
                       zip(yushang_item.get('impact_markets',[]),yushang_item.get('impact_relations',[]))):return False
        elif k=='market':
            if (v!=yushang_item.get('origin_market') and v not in yushang_item.get('markets',[])
                    and v not in yushang_item.get('impact_markets',[])):return False
        elif yushang_item.get(k)!=v:return False
    return True


def yushang_news(yushang_path: Path, yushang_query: str, *, admin=False, yushang_history_floor=None, yushang_shared=None) -> dict:
    yushang_params = parse_qs(yushang_query, keep_blank_values=True, max_num_fields=24)
    extra_keys={'source','lang','originals','annotated'} if admin else set()
    if set(yushang_params) - extra_keys - _YUSHANG_CLASS_FILTERS - {"limit", "published_from", "published_to", "cursor", "ticker"}:
        raise ValueError("unsupported news filter")
    if any(len(yushang_values) != 1 for yushang_values in yushang_params.values()):
        raise ValueError("query parameters must not repeat")
    yushang_limit_raw = yushang_params.get("limit", ["50"])[0]
    if re.fullmatch(r"[1-9][0-9]{0,2}", yushang_limit_raw) is None or int(yushang_limit_raw) > 300:
        raise ValueError("limit must be within 1..300")
    yushang_limit = int(yushang_limit_raw)
    yushang_floor = _yushang_parse_filter(yushang_params["published_from"][0]) if "published_from" in yushang_params else None
    yushang_extra = {k: v[0] for k, v in yushang_params.items() if k in _YUSHANG_CLASS_FILTERS or k in ('ticker','published_to') or k in extra_keys}
    yushang_rules=_yushang_filters(yushang_params)
    yushang_filters = hashlib.sha256(json.dumps(yushang_extra, sort_keys=True).encode()).hexdigest() if yushang_extra else ''
    yushang_where = ["n.yushang_seq <= ?"]
    with closing(yushang_shared.connect() if yushang_shared is not None else yushang_db(yushang_path, yushang_read_only=True)) as yushang_conn:
        if not yushang_conn.in_transaction:yushang_conn.execute("BEGIN")
        if "cursor" in yushang_params:
            yushang_saved_floor, yushang_snapshot, yushang_boundary, yushang_seq = _yushang_decode_cursor(yushang_params["cursor"][0], yushang_filters)
            if yushang_floor is not None and yushang_saved_floor != yushang_floor:
                raise ValueError("cursor does not match published_from")
            yushang_floor = yushang_saved_floor
            yushang_where.append("(n.yushang_published_at, n.yushang_seq) < (?, ?)")
            yushang_args = [yushang_snapshot, yushang_boundary, yushang_seq]
        else:
            yushang_snapshot = yushang_conn.execute("SELECT COALESCE(MAX(yushang_seq), 0) FROM yushang_news").fetchone()[0]
            yushang_args = [yushang_snapshot]
        if yushang_floor is not None:
            yushang_where.append("n.yushang_published_at >= ?")
            yushang_args.append(yushang_floor)
        if yushang_history_floor is not None:
            # Apply after decoding the cursor; a supplied snapshot/cursor never lifts the service floor.
            yushang_where.append('n.yushang_published_at >= ?')
            yushang_args.append(yushang_history_floor)
        if 'published_to' in yushang_params:
            yushang_where.append('n.yushang_published_at <= ?')
            yushang_args.append(_yushang_parse_filter(yushang_params['published_to'][0]))
        if 'story_id' in yushang_rules:
            yushang_where.append('s.yushang_id=?');yushang_args.append(yushang_rules['story_id'])
        if 'min_importance' in yushang_rules or 'theme' in yushang_rules or 'topic' in yushang_rules:
            yushang_where.append('a.news_id IS NOT NULL')
        if 'sector' in yushang_rules:
            yushang_where.append('(a.news_id IS NOT NULL OR t.sector IS NOT NULL)')
        if admin:
            for key,allowed in [('annotated',('yes','no')),('originals',('0','1')),('lang',('zh','en','unknown'))]:
                if key in yushang_extra and yushang_extra[key] not in allowed:raise ValueError('筛选条件不合法')
            if 'source' in yushang_extra:
                if not 1<=len(yushang_extra['source'])<=160:raise ValueError('来源名称不合法')
                yushang_where.append('n.yushang_source_name=?');yushang_args.append(yushang_extra['source'])
            if 'lang' in yushang_extra:
                yushang_where.append("coalesce(p.lang,'unknown')=?");yushang_args.append(yushang_extra['lang'])
            if 'annotated' in yushang_extra:
                yushang_where.append('a.news_id IS NOT NULL' if yushang_extra['annotated']=='yes' else 'a.news_id IS NULL')
            if yushang_extra.get('originals')=='1':yushang_where.append('m.yushang_story_seq=n.yushang_seq')
        if 'ticker' in yushang_params:
            value=re.sub(r'^(sh|sz|bj)(?=\d{6}$)|\.(sh|sz|bj)$','',yushang_params['ticker'][0].strip(),flags=re.I)
            if not re.fullmatch('[0-9]{6}',value):raise ValueError('only six-digit ticker codes supported')
            # Discovery includes model suggestions. Verification is a separate field.
            yushang_where.append("(t.ticker=? OR EXISTS (SELECT 1 FROM json_each(a.result,'$.tickers') jt WHERE jt.value=?))")
            yushang_args.extend([value,value])
        yushang_cursor=yushang_conn.execute(_YUSHANG_JOIN+' WHERE '+' AND '.join(yushang_where)+_YUSHANG_ORDER,yushang_args)
        yushang_rows=[]
        yushang_items=[]
        for yushang_row in yushang_cursor:
            yushang_item=_yushang_public_item(yushang_row,yushang_row['yushang_story_id'],yushang_row['yushang_story_title'])
            if not _yushang_matches(yushang_item,yushang_rules):continue
            yushang_rows.append(yushang_row);yushang_items.append(yushang_item)
            if len(yushang_rows)>yushang_limit:break
        counts={}
        if admin and yushang_rows:
            anchors=list({row['anchor'] for row in yushang_rows})
            counts=dict(yushang_conn.execute('SELECT yushang_story_seq,COUNT(*) FROM yushang_story_members WHERE yushang_story_seq IN ('+
                ','.join('?' for _ in anchors)+') AND yushang_news_seq<=? GROUP BY yushang_story_seq',(*anchors,yushang_snapshot)))
    yushang_more = len(yushang_rows) > yushang_limit
    yushang_page = yushang_rows[:yushang_limit]
    return {
        "items": [{**yushang_item,
                   **({'lang':row['lang'],'is_original':row['anchor']==row['yushang_seq'],'story_count':counts.get(row['anchor'],1)} if admin else {})}
                  for row,yushang_item in zip(yushang_page,yushang_items)],
        "next_cursor": _yushang_encode_cursor(yushang_floor, yushang_snapshot, yushang_page[-1], yushang_filters) if yushang_more else None,
        "has_more": yushang_more,
    }


def yushang_story(yushang_path: Path, yushang_id: str, *, yushang_history_floor=None, yushang_shared=None) -> dict | None:
    with closing(yushang_shared.connect() if yushang_shared is not None else yushang_db(yushang_path, yushang_read_only=True)) as yushang_conn:
        # Counts and returned members must describe the same snapshot during polling.
        if not yushang_conn.in_transaction:yushang_conn.execute("BEGIN")
        yushang_seed = yushang_conn.execute("""SELECT s.* FROM yushang_news AS n
            JOIN yushang_story_members AS m ON m.yushang_news_seq = n.yushang_seq
            JOIN yushang_news AS s ON s.yushang_seq = m.yushang_story_seq WHERE n.yushang_id = ?""",
            (yushang_id,)).fetchone()
        if yushang_seed is None:
            return None
        yushang_members = """ FROM yushang_story_members AS m
            JOIN yushang_news AS n ON n.yushang_seq = m.yushang_news_seq WHERE m.yushang_story_seq = ?"""
        yushang_args = (yushang_seed['yushang_seq'],)
        yushang_history_sql = ''
        if yushang_history_floor is not None:
            yushang_history_sql = ' AND n.yushang_published_at >= ?'
            yushang_args += (yushang_history_floor,)
        yushang_count, yushang_sources = yushang_conn.execute(
            "SELECT COUNT(*), COUNT(DISTINCT n.yushang_source_name)" + yushang_members + yushang_history_sql,
            yushang_args).fetchone()
        if not yushang_count:
            return None
        yushang_rows = yushang_conn.execute(_YUSHANG_JOIN + " WHERE m.yushang_story_seq = ?" + yushang_history_sql +
            " ORDER BY n.yushang_published_at, n.yushang_seq LIMIT ?", (*yushang_args, _YUSHANG_STORY_ITEM_LIMIT)).fetchall()
    yushang_story_id, yushang_title = yushang_seed["yushang_id"], yushang_seed["yushang_title"]
    return {"id": yushang_story_id, "title": yushang_title, "item_count": yushang_count,
            "source_count": yushang_sources, "items_truncated": yushang_count > len(yushang_rows),
            "story": {"id": yushang_story_id, "title": yushang_title, "event_count": yushang_count},
            "items": [_yushang_public_item(yushang_row, yushang_story_id, yushang_title) for yushang_row in yushang_rows]}


class YushangServer(ThreadingHTTPServer):
    def __init__(self, yushang_port: int, yushang_path: Path, yushang_sources: list[YushangSource], *, lan=True):
        self.lan=lan
        self.yushang_merchant=None
        self.yushang_gateway=None
        self.yushang_manage_port=None
        self.yushang_gateway_ready=threading.Event()
        self.yushang_slots=threading.BoundedSemaphore(48)
        self.yushang_upgrading=threading.Event()
        self.yushang_write_lock=threading.Lock()
        self.yushang_writers=0
        super().__init__(('0.0.0.0' if lan else _YUSHANG_BIND, yushang_port), _YushangHandler)
        self.yushang_db_path = yushang_path
        self.yushang_status: dict[str, dict] = {}
        self.yushang_lock = threading.Lock()
        self.yushang_stop = threading.Event()
        self.yushang_commit_guard = None
        self.yushang_health_update = None
        self.yushang_source_names: set[str] = set()
        self.yushang_threads: list[threading.Thread] = []
        for yushang_source in yushang_sources:
            self.yushang_add_source(yushang_source)

    def server_close(self):
        try:
            yushang_workspace = getattr(getattr(self, 'admin', None), 'yushang_workspace', None)
            if yushang_workspace is not None:
                yushang_workspace.close()
        finally:
            super().server_close()

    @contextmanager
    def yushang_serve_merchant(self, yushang_port, yushang_secret=None, yushang_manage_port=18103):
        if self.lan or self.yushang_merchant is not None:
            raise ValueError('merchant mode requires independent local control')
        with ExitStack() as yushang_stack:
            yushang_gateway=yushang_stack.enter_context(_YushangMerchantGateway(self,yushang_port,_YushangMerchantHandler))
            yushang_private=(yushang_stack.enter_context(_YushangMerchantGateway(self,yushang_manage_port,_YushangMerchantPrivateHandler))
                             if yushang_secret is not None else None)
            self.yushang_merchant=YushangMerchant(self.yushang_db_path,yushang_secret)
            self.yushang_gateway=yushang_gateway.server_port
            self.yushang_manage_port=yushang_private.server_port if yushang_private else None
            for yushang_listener in (yushang_gateway,yushang_private):
                if yushang_listener is not None:
                    yushang_thread=threading.Thread(target=yushang_listener.serve_forever,daemon=True)
                    yushang_thread.start()
                    yushang_stack.callback(yushang_thread.join)
                    yushang_stack.callback(yushang_listener.shutdown)
            yushang_stack.callback(self.yushang_gateway_ready.clear)
            yield yushang_gateway

    def verify_request(self,request,client_address):
        yushang_peer=client_address[0];yushang_dest=request.getsockname()[0]
        return (yushang_peer==yushang_dest=='127.0.0.1' or
                (self.lan and yushang_lan_ip(yushang_peer) and yushang_lan_ip(yushang_dest)))

    def process_request(self,request,client_address):
        if not self.yushang_slots.acquire(blocking=False):
            self.shutdown_request(request);return
        try:super().process_request(request,client_address)
        except BaseException:
            self.yushang_slots.release();raise

    def process_request_thread(self,request,client_address):
        try:super().process_request_thread(request,client_address)
        finally:self.yushang_slots.release()

    def yushang_add_source(self, yushang_source: YushangSource) -> threading.Thread:
        """Register a source before starting its independent worker thread."""
        with self.yushang_lock:
            yushang_name = yushang_source.yushang_name
            if yushang_name in self.yushang_source_names:
                raise ValueError("source is already scheduled")
            self.yushang_source_names.add(yushang_name)
            self.yushang_status.setdefault(yushang_name, {"status": "pending"})
            yushang_thread = threading.Thread(target=self.yushang_poll, args=(yushang_source,), daemon=True)
            self.yushang_threads.append(yushang_thread)
        return yushang_thread

    def yushang_poll(self, yushang_source: YushangSource) -> None:
        while not self.yushang_stop.is_set():
            yushang_options = {'yushang_merchant':True} if self.yushang_merchant is not None else {}
            yushang_outcome = _yushang_read_source(self.yushang_db_path, yushang_source, self.yushang_commit_guard,**yushang_options)
            if yushang_outcome is None:
                break
            yushang_checked = _yushang_iso(datetime.now(timezone.utc))
            with self.yushang_lock:
                yushang_previous = self.yushang_status[yushang_source.yushang_name]
                yushang_outcome["last_checked"] = yushang_checked
                if yushang_outcome["status"] == "ok":
                    yushang_outcome["last_success"] = yushang_checked
                elif "last_success" in yushang_previous:
                    yushang_outcome["last_success"] = yushang_previous["last_success"]
                if 'latest_article' in yushang_previous and yushang_outcome['status']=='error':
                    yushang_outcome['latest_article']=yushang_previous['latest_article']
                self.yushang_status[yushang_source.yushang_name] = yushang_outcome
                if self.yushang_health_update is not None:
                    self.yushang_health_update(self.yushang_status)
            self.yushang_stop.wait(yushang_source.yushang_poll_seconds)


class _YushangHandler(BaseHTTPRequestHandler):
    server: YushangServer

    def setup(self):
        self.request.settimeout(5)
        super().setup()

    def log_message(self, format, *args):
        pass

    def _yushang_reply(self, yushang_code: int, yushang_payload: dict, *, yushang_market=False) -> None:
        yushang_data = json.dumps(yushang_payload, ensure_ascii=True).encode()
        if yushang_market and len(yushang_data) > 2*1024*1024:
            yushang_code = 413
            yushang_data = b'{"error":"response_too_large"}'
        self.send_response(yushang_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(yushang_data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if yushang_market:
            if yushang_code == 429 and 'retry_at' in yushang_payload:
                self.send_header('Retry-After',str(max(1,yushang_payload['retry_at']-int(datetime.now(timezone.utc).timestamp()))))
        else:
            self.send_header("Vary", "Origin")
            yushang_origin = self.headers.get("Origin", "")
            if _YUSHANG_LOOPBACK_ORIGIN.fullmatch(yushang_origin):
                self.send_header("Access-Control-Allow-Origin", yushang_origin)
        self.end_headers()
        self.wfile.write(yushang_data)

    def _valid_local_host(self):
        if (self.client_address[0]!='127.0.0.1' or self.connection.getsockname()[0]!='127.0.0.1'
            or any(k.lower().startswith(('forwarded','x-forwarded-','x-real-ip')) for k in self.headers)):return False
        port=self.server.server_address[1]
        allowed={f'localhost:{port}',f'127.0.0.1:{port}'}
        if port==80: allowed.update(('localhost','127.0.0.1'))
        hosts=self.headers.get_all('Host',[])
        return len(hosts)==1 and hosts[0].lower() in allowed

    def _yushang_authorize(self,write=False):
        if self.server.yushang_merchant is not None:
            self._yushang_reply(404,{'error':'use_merchant_gateway'},yushang_market=True)
            return False
        yushang_hosts=self.headers.get_all('Host',[])
        if len(yushang_hosts)!=1 or not yushang_endpoint_allowed(self.client_address[0],self.connection.getsockname()[0],
                yushang_hosts[0],self.server.server_address[1],self.server.lan):
            self._yushang_reply(403,{'error':'invalid data endpoint'});return False
        try:yushang_scope=yushang_key_scope(self.server.yushang_db_path,self.headers.get_all('X-API-Key',[]))
        except (OSError,sqlite3.Error):
            self._yushang_reply(503,{'error':'credential storage unavailable'});return False
        if not yushang_scope:
            self._yushang_reply(401,{'error':'missing or invalid X-API-Key'});return False
        if write and yushang_scope!='write':
            self._yushang_reply(403,{'error':'write permission required'});return False
        return True

    def _signal_write(self):
        if self.path.startswith('/admin/'):
            from yushang_admin import yushang_admin_http
            return yushang_admin_http(self)
        # Native application issues local JSON over the Rust bridge. No browser-origin writes.
        if not self._yushang_authorize(write=True):return
        if ('Origin' in self.headers or 'Sec-Fetch-Site' in self.headers
                or 'Transfer-Encoding' in self.headers):
            self._yushang_reply(403,{'error':'local application only'})
            return
        if not re.fullmatch(r'/v1/signals/rules(?:/[A-Za-z0-9_-]{1,80})?', self.path):
            self._yushang_reply(404,{'error':'unknown path'});return
        try:
            lengths=self.headers.get_all('Content-Length',[])
            if len(lengths)>1 or (lengths and not re.fullmatch(r'[0-9]{1,5}',lengths[0])):raise ValueError()
            length=int(lengths[0]) if lengths else 0
            if length>16384 or (self.command=='DELETE' and length):raise ValueError()
            if self.command!='DELETE' and (not length or self.headers.get_content_type()!='application/json'):raise ValueError()
            data=json.loads(self.rfile.read(length).decode('utf-8')) if length else None
            if length and not isinstance(data,dict):raise ValueError()
            result=yushang_signal_request(self.server.yushang_db_path,self.command,self.path,'',data)
            self._yushang_reply(200,result) if result is not None else self._yushang_reply(404,{'error':'unknown rule'})
        except (ValueError,TypeError,RecursionError):self._yushang_reply(400,{'error':'invalid rule request'})
        except (RuntimeError,sqlite3.Error):self._yushang_reply(503,{'error':'rule storage unavailable'})

    def _yushang_write(self):
        server=self.server
        with server.yushang_write_lock:
            if server.yushang_upgrading.is_set():
                return self._yushang_reply(503,{'error':'采集端正在升级，请稍后重试'})
            server.yushang_writers+=1
        try:return self._signal_write()
        finally:
            with server.yushang_write_lock:server.yushang_writers-=1

    do_POST=do_PATCH=do_DELETE=_yushang_write

    def do_GET(self):
        if self.path in ('/docs','/docs/','/admin') or self.path.startswith('/admin/') or self.path.startswith('/admin?'):
            from yushang_admin import yushang_admin_http
            return yushang_admin_http(self)
        if not (self.path=='/healthz' and self._valid_local_host()) and not self._yushang_authorize():return
        return self._yushang_data_read()

    def _yushang_data_read(self, yushang_customer=None, yushang_digest=None):
        yushang_market = yushang_customer is not None
        yushang_shared = None
        if yushang_market:
            yushang_projection = getattr(self.server.yushang_control,'yushang_projection',None)
            if yushang_projection is not None:
                yushang_shared = yushang_projection()
                if yushang_shared is None:raise YushangMerchantError(503,'gateway_unavailable')
        yushang_reply = self._yushang_reply if not yushang_market else self._yushang_market_reply
        yushang_floor = _yushang_iso(datetime.now(timezone.utc)-timedelta(days=30)) if yushang_market else None
        try:
            if not self.path.startswith("/") or self.path.startswith("//"):
                raise ValueError("expected a local path")
            yushang_target = urlsplit(self.path)
            yushang_story_route = _YUSHANG_STORY_PATH.fullmatch(yushang_target.path)
            if self.path=='/v1/system/version':
                from yushang_updates import yushang_public_version
                yushang_result=yushang_public_version(self.server)
            elif yushang_target.path in ('/v1/briefing','/v1/briefing/history'):
                from yushang_briefing import yushang_briefing_request
                yushang_result=yushang_briefing_request(self.server.yushang_db_path,yushang_target.path,yushang_target.query,yushang_shared=yushang_shared)
                if yushang_result is None:
                    yushang_reply(404,{'error':'briefing not generated'});return
            elif yushang_target.path == "/v1/news":
                yushang_result = yushang_news(self.server.yushang_db_path, yushang_target.query, yushang_history_floor=yushang_floor,yushang_shared=yushang_shared)
            elif re.fullmatch(r'/v1/news/rss-[0-9a-f]{64}',yushang_target.path):
                key=yushang_target.path.split('/')[-1]
                with closing(yushang_shared.connect() if yushang_shared is not None else yushang_db(self.server.yushang_db_path,yushang_read_only=True)) as db:
                    row=db.execute(_YUSHANG_JOIN+' WHERE n.yushang_id=?'+(' AND n.yushang_published_at>=?' if yushang_floor else ''),
                                   (key,yushang_floor) if yushang_floor else (key,)).fetchone()
                if row is None:
                    yushang_reply(404,{'error':'missing article'});return
                yushang_result=_yushang_public_item(row,row['yushang_story_id'],row['yushang_story_title'])
                yushang_result['can_full']=False
            elif yushang_target.path in ('/v1/signals/rules','/v1/signals/rules/hits'):
                yushang_args = (self.server.yushang_db_path, 'GET', yushang_target.path, yushang_target.query, None)
                yushang_result = (yushang_merchant_signal_request(*yushang_args,yushang_customer,yushang_digest,yushang_shared=yushang_shared) if yushang_market
                                  else yushang_signal_request(*yushang_args))
            elif (yushang_target.path in ('/v1/themes/overview','/v1/sectors/overview') or
                  re.fullmatch(r'/v1/sectors/sector\.[a-z_]+/quote',yushang_target.path)):
                from yushang_overviews import yushang_overview
                yushang_result=yushang_overview(self.server.yushang_db_path,yushang_target.path,yushang_target.query,yushang_shared=yushang_shared)
            elif yushang_target.path == '/v1/market/close':
                from yushang_close import yushang_close_request
                # A shared merchant has a separate entitlement database, never a second market archive.
                yushang_db_file = (self.server.yushang_control.yushang_admin.db if yushang_shared is not None
                                   else self.server.yushang_db_path)
                yushang_result = yushang_close_request(yushang_db_file, yushang_target.query)
            elif yushang_target.path == '/v1/calendar':
                from yushang_calendar import yushang_calendar_request
                yushang_result = yushang_calendar_request(yushang_target.query)
            elif yushang_story_route:
                if yushang_target.query:
                    raise ValueError("story detail does not accept query parameters")
                yushang_result = yushang_story(self.server.yushang_db_path, yushang_story_route[1], yushang_history_floor=yushang_floor,yushang_shared=yushang_shared)
                if yushang_result is None:
                    yushang_reply(404, {"error": "story not found"})
                    return
            elif yushang_target.path == "/healthz" and not yushang_target.query:
                with closing(yushang_db(self.server.yushang_db_path, yushang_read_only=True)) as yushang_conn:
                    yushang_conn.execute("SELECT yushang_id FROM yushang_news LIMIT 1").fetchone()
                with self.server.yushang_lock:
                    yushang_sources = dict(self.server.yushang_status)
                yushang_result = {"status": "ok", "sources": yushang_sources}
                if getattr(self.server,'admin',None) is not None:
                    yushang_result.update(service='antitone.collector',admin='/admin',version=1)
            else:
                from yushang_markets import YUSHANG_MARKET_PATHS, yushang_market_request
                if (yushang_target.path not in YUSHANG_MARKET_PATHS and
                        not re.fullmatch(r'/v1/entities/[a-zA-Z0-9.]{1,32}/(fundamentals|financials)',yushang_target.path)):
                    yushang_reply(404, {"error": "unsupported endpoint"})
                    return
                yushang_result = yushang_market_request(yushang_target.path, yushang_target.query)
                if not isinstance(yushang_result, dict):
                    yushang_reply(503, {"error":"data unavailable"})
                    return
        except YushangMerchantError:
            raise
        except (RuntimeError, OSError):
            yushang_reply(503, {"error": "upstream data unavailable"})
            return
        except ValueError as yushang_exc:
            yushang_reply(400, {"error": 'invalid_request' if yushang_market else str(yushang_exc)})
            return
        except sqlite3.Error:
            yushang_reply(503, {"error": "collector database unavailable"})
            return
        yushang_reply(200, yushang_result)


_YUSHANG_MERCHANT_READ = frozenset((
    '/v1/news','/v1/briefing','/v1/briefing/history','/v1/calendar','/v1/quotes','/v1/stocks/kline',
    '/v1/company-profile','/v1/research/reports','/v1/market/breadth','/v1/market/close','/v1/themes/overview','/v1/sectors/overview',
    '/v1/signals/rules','/v1/signals/rules/hits','/v1/astock/zt','/v1/astock/zb','/v1/astock/ladder','/v1/astock/lhb','/v1/astock/auction',
))
_YUSHANG_MERCHANT_DETAIL = re.compile(r'/v1/(?:news/rss-[0-9a-f]{64}|stories/[A-Za-z0-9_-]{1,128}|sectors/sector\.[a-z_]{1,64}/quote|entities/[A-Za-z0-9.]{1,32}/(?:fundamentals|financials))')


def yushang_merchant_body(yushang_handler, yushang_allow_empty=False):
    yushang_headers=yushang_handler.headers
    yushang_lengths=yushang_headers.get_all('Content-Length',[])
    if ('Transfer-Encoding' in yushang_headers or len(yushang_lengths)>1 or
        (yushang_lengths and not re.fullmatch(r'[0-9]{1,5}',yushang_lengths[0]))):
        raise ValueError('invalid body')
    yushang_length=int(yushang_lengths[0]) if yushang_lengths else 0
    if yushang_allow_empty:
        if yushang_length:
            raise ValueError('unexpected body')
        return None
    if not 1<=yushang_length<=16384 or len(yushang_headers.get_all('Content-Type',[]))!=1 or yushang_headers.get_content_type()!='application/json':
        raise ValueError('invalid body')
    from yushang_manager import _yushang_decode
    yushang_data=_yushang_decode(yushang_handler.rfile.read(yushang_length),16384)
    if not isinstance(yushang_data,dict):
        raise ValueError('invalid body')
    return yushang_data


class _YushangMerchantGateway(ThreadingHTTPServer):
    # The reverse proxy can reach data routes only, even if its path rules are too broad.
    allow_reuse_address = True

    def __init__(self, yushang_control, yushang_port, yushang_handler):
        self.yushang_control=yushang_control
        self.yushang_slots=threading.BoundedSemaphore(16 if yushang_handler is _YushangMerchantPrivateHandler else 48)
        self.yushang_db_path=yushang_control.yushang_db_path
        super().__init__((_YUSHANG_BIND,yushang_port),yushang_handler)

    def process_request(self,yushang_request,yushang_address):
        if not self.yushang_slots.acquire(blocking=False):
            return self.shutdown_request(yushang_request)
        try:
            super().process_request(yushang_request,yushang_address)
        except BaseException:
            self.yushang_slots.release()
            raise

    def process_request_thread(self,yushang_request,yushang_address):
        try:
            super().process_request_thread(yushang_request,yushang_address)
        finally:
            self.yushang_slots.release()


class _YushangMerchantPrivateHandler(_YushangHandler):
    def _yushang_private_request(self):
        from yushang_admin import yushang_merchant_automation_http
        return yushang_merchant_automation_http(self)

    do_GET=do_POST=do_PATCH=do_DELETE=_yushang_private_request


class _YushangMerchantHandler(_YushangHandler):
    def _yushang_market_reply(self,yushang_status,yushang_payload):
        return self._yushang_reply(yushang_status,yushang_payload,yushang_market=True)

    def _yushang_gateway_request(self):
        yushang_hosts=self.headers.get_all('Host',[])
        if (len(yushang_hosts)!=1 or not yushang_endpoint_allowed(self.client_address[0],self.connection.getsockname()[0],
                yushang_hosts[0],self.server.server_port,False) or 'Origin' in self.headers or 'Sec-Fetch-Site' in self.headers):
            return self._yushang_market_reply(403,{'error':'invalid_endpoint'})
        yushang_control=self.server.yushang_control
        yushang_gate=yushang_control.yushang_merchant
        if not yushang_control.yushang_gateway_ready.is_set() or yushang_control.yushang_upgrading.is_set():
            return self._yushang_market_reply(503,{'error':'gateway_unavailable'})
        yushang_counted=False
        try:
            if len(self.path)>8192 or not re.fullmatch(r'/v1/[A-Za-z0-9/._-]+(?:\?[^#\x00-\x20]*)?',self.path):
                return self._yushang_market_reply(404,{'error':'unknown_path'})
            yushang_target=urlsplit(self.path)
            yushang_path=yushang_target.path
            yushang_keys=self.headers.get_all('X-API-Key',[])
            yushang_token=yushang_bearer(self.headers,'ats_')
            yushang_write=self.command!='GET'
            if yushang_path=='/v1/session':
                if self.command!='POST' or yushang_target.query:
                    return self._yushang_market_reply(404,{'error':'unknown_path'})
            elif (not yushang_write and yushang_path not in _YUSHANG_MERCHANT_READ and not _YUSHANG_MERCHANT_DETAIL.fullmatch(yushang_path)) or (
                  yushang_write and (yushang_target.query or not ((self.command=='POST' and yushang_path=='/v1/signals/rules') or
                      (self.command in ('PATCH','DELETE') and re.fullmatch(r'/v1/signals/rules/[1-9][0-9]{0,18}',yushang_path))))):
                return self._yushang_market_reply(404,{'error':'unknown_path'})
            if yushang_write or hasattr(yushang_control,'yushang_projection'):
                # An in-flight customer read also prevents closing the shared gateway.
                with yushang_control.yushang_write_lock:
                    if yushang_control.yushang_upgrading.is_set():
                        return self._yushang_market_reply(503,{'error':'upgrading'})
                    yushang_control.yushang_writers+=1
                    yushang_counted=True
            if yushang_path=='/v1/session':
                yushang_body=yushang_merchant_body(self)
                if yushang_body.get('action')=='open':
                    if len(yushang_keys)!=1 or 'Authorization' in self.headers:
                        raise YushangMerchantError(401,'invalid_key')
                elif yushang_keys or not yushang_token:
                    raise YushangMerchantError(401,'invalid_session')
                yushang_data=yushang_gate.yushang_session(yushang_body,yushang_keys[0] if yushang_keys else None,yushang_token)
                return self._yushang_market_reply(200,yushang_data)
            if yushang_keys or not yushang_token:
                raise YushangMerchantError(401,'invalid_session')
            with yushang_gate.yushang_business(yushang_token,yushang_write) as (yushang_customer,yushang_digest):
                if not yushang_write:
                    yushang_merchant_body(self,True)
                    return self._yushang_data_read(yushang_customer,yushang_digest)
                yushang_body=yushang_merchant_body(self,self.command=='DELETE')
                yushang_data=yushang_merchant_signal_request(self.server.yushang_db_path,self.command,yushang_path,'',
                                                          yushang_body,yushang_customer,yushang_digest)
                return self._yushang_market_reply(200,yushang_data) if yushang_data is not None else self._yushang_market_reply(404,{'error':'unknown_rule'})
        except YushangMerchantError as yushang_exc:
            return self._yushang_market_reply(yushang_exc.status,yushang_exc.body)
        except (ValueError,TypeError,RecursionError):
            return self._yushang_market_reply(400,{'error':'invalid_request'})
        except (RuntimeError,sqlite3.Error):
            return self._yushang_market_reply(503,{'error':'storage_unavailable'})
        finally:
            if yushang_counted:
                with yushang_control.yushang_write_lock:
                    yushang_control.yushang_writers-=1

    do_GET=do_POST=do_PATCH=do_DELETE=_yushang_gateway_request


def yushang_startup_sources(yushang_config, yushang_channels):
    yushang_sources = yushang_load_config(yushang_config) + channel_sources(yushang_channels)
    if len({yushang_source.yushang_name for yushang_source in yushang_sources}) != len(yushang_sources):
        raise ValueError('duplicate source names')
    return yushang_sources


def _yushang_cli_sources(yushang_args, yushang_path, yushang_default, yushang_base):
    from yushang_supervisor import yushang_bootstrap_feeds, yushang_standalone_config
    yushang_config = yushang_args.config
    if yushang_config is None:
        yushang_local = yushang_standalone_config(yushang_path, yushang_default)
        # An explicit custom database without a config keeps the original empty
        # input unless that instance has a saved startup config from the launcher.
        if yushang_args.db is None or os.path.lexists(yushang_local):
            yushang_bootstrap_feeds(yushang_local, yushang_path, yushang_base, yushang_seed=yushang_args.db is None,
                                     yushang_presets=not yushang_args.channel and not yushang_args.once)
            yushang_config = yushang_local
    return yushang_startup_sources(yushang_config, yushang_args.channel)


def yushang_main() -> int:
    yushang_cli = argparse.ArgumentParser(description=__doc__)
    yushang_cli.add_argument('--channel', action='append', default=[], help='Opt-in domestic channel id; repeat for multiple providers')
    yushang_cli.add_argument('--start-paused', action='store_true',help='Start local administration without fetching subscribed feeds until resumed')
    yushang_cli.add_argument('--list-channels', action='store_true', help='Print selectors without starting the collector')
    yushang_cli.add_argument("--config", type=Path, help="local JSON feed configuration; a fresh default database starts with bundled feeds")
    yushang_cli.add_argument("--db", type=Path, help="standalone SQLite database (defaults to per-user data directory)")
    yushang_cli.add_argument("--local-only",action="store_true",help="bind to 127.0.0.1 only; personal data requests still require X-API-Key")
    yushang_cli.add_argument('--merchant-mode',action='store_true',help='opt in to merchant-only data gateway on a second loopback port')
    yushang_cli.add_argument('--merchant-port',type=int,help='merchant business gateway loopback port; default 18102 (0 selects a free port)')
    yushang_cli.add_argument("--port", type=int, default=YUSHANG_DEFAULT_PORT, help="LAN data and local admin port (default: 8101; 0 selects a free port)")
    yushang_cli.add_argument("--once", action="store_true", help="poll configured sources once and exit without starting HTTP")
    yushang_args = yushang_cli.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    if not 0 <= yushang_args.port <= 65535:
        yushang_cli.error("port must be within 0..65535")
    yushang_mode = os.environ.get('ANTITONE_MERCHANT_MODE','0')
    if yushang_mode not in ('0','1'):
        yushang_cli.error('ANTITONE_MERCHANT_MODE must be 0 or 1')
    yushang_enabled = yushang_args.merchant_mode or yushang_mode == '1'
    yushang_port = yushang_args.merchant_port
    yushang_secret = None
    yushang_manage_port = None
    if yushang_enabled:
        yushang_secret=os.environ.get('ANTITONE_MERCHANT_MANAGE_TOKEN')
        if yushang_secret is not None and not re.fullmatch(r'ata_[0-9a-f]{64}',yushang_secret):
            yushang_cli.error('ANTITONE_MERCHANT_MANAGE_TOKEN must be ata_ followed by 64 lowercase hex digits')
        try:
            if yushang_port is None:
                yushang_port=int(os.environ.get('ANTITONE_MERCHANT_PORT','18102'))
            if yushang_secret:
                yushang_manage_port=int(os.environ.get('ANTITONE_MERCHANT_MANAGE_PORT','18103'))
            yushang_ports=[yushang_args.port,yushang_port]+([yushang_manage_port] if yushang_manage_port is not None else [])
            yushang_fixed=[yushang_value for yushang_value in yushang_ports if yushang_value]
            if any(not 0<=yushang_value<=65535 for yushang_value in yushang_ports) or len(set(yushang_fixed))!=len(yushang_fixed):
                raise ValueError()
        except ValueError:
            yushang_cli.error('merchant ports must be within 0..65535 and differ from the admin port and one another')
        if yushang_args.once:
            yushang_cli.error('merchant mode requires the long-running standalone collector')
    elif yushang_port is not None:
        yushang_cli.error('--merchant-port requires --merchant-mode')
    try:
        if yushang_args.list_channels:
            from yushang_china import YUSHANG_CHANNELS
            print(json.dumps(YUSHANG_CHANNELS,ensure_ascii=False,indent=2))
            return 0
        from yushang_supervisor import yushang_admission, yushang_standalone_paths
        yushang_base = Path(__file__).resolve().parent
        yushang_path, yushang_default, yushang_legacy = yushang_standalone_paths(yushang_args.db, yushang_base)
        if yushang_enabled and (yushang_args.db is None or yushang_default or yushang_path == yushang_legacy.resolve()):
            raise ValueError('merchant mode requires an explicit, separate --db, not the default or legacy personal database')
        if yushang_args.once:
            yushang_sources = yushang_startup_sources(yushang_args.config, yushang_args.channel)
            with yushang_admission(yushang_path):
                yushang_init_db(yushang_path)
                yushang_outcomes = {yushang_source.yushang_name: _yushang_read_source(yushang_path, yushang_source)
                                    for yushang_source in yushang_sources}
            print(json.dumps(yushang_outcomes))
            return int(any(yushang_outcome["status"] != "ok" for yushang_outcome in yushang_outcomes.values()))
        from yushang_admin import YushangAdmin, yushang_cli_feed_seed, yushang_cli_saved_feeds
        import yushang_manager as manager
        if yushang_args.port and manager._yushang_port_busy(yushang_args.port):
            raise ValueError('采集端端口已被占用')
        with YushangServer(yushang_args.port, yushang_path, [],lan=not (yushang_args.local_only or yushang_enabled)) as yushang_server, ExitStack() as leases:
            # CLI and one-shot work cannot cross an upgrade/rollback boundary.
            leases.enter_context(yushang_admission(yushang_path))
            if yushang_path.is_file():
                with closing(yushang_db(yushang_path,yushang_read_only=True)) as check:
                    _yushang_check_db_owner(check)
            root=manager._yushang_storage(yushang_path.parent/('.'+yushang_path.name+'-admin'))
            if not leases.enter_context(manager._yushang_lock(root/'service.lock')):
                raise ValueError('本机已有同一数据库的采集器，请使用原管理后台，或指定独立 --db')
            yushang_sources = _yushang_cli_sources(yushang_args, yushang_path, yushang_default, yushang_base)
            yushang_cli_saved_feeds(root, yushang_cli_feed_seed(yushang_sources)[-1])
            yushang_init_db(yushang_path)
            from yushang_supervisor import yushang_barrier
            from yushang_updates import YUSHANG_VERSION
            yushang_barrier(yushang_path,YUSHANG_VERSION,yushang_server.server_port)
            if yushang_enabled:
                leases.enter_context(yushang_server.yushang_serve_merchant(yushang_port,yushang_secret,yushang_manage_port))
            def _yushang_interrupt(yushang_signal, yushang_frame):
                raise KeyboardInterrupt

            signal.signal(signal.SIGTERM, _yushang_interrupt)
            try:
                yushang_server.admin=YushangAdmin(yushang_server,sys.modules[__name__],yushang_sources,start_paused=yushang_args.start_paused)
                yushang_server.yushang_gateway_ready.set()
                print(f"listening on http://{_YUSHANG_BIND}:{yushang_server.server_address[1]}", flush=True)
                if yushang_enabled:
                    logging.info('Merchant gateway: http://127.0.0.1:%d (data only); private admin: /admin',yushang_server.yushang_gateway)
                    if yushang_server.yushang_manage_port is not None:
                        logging.info('Merchant automation: http://127.0.0.1:%d/admin/api/merchant/entitlements (private only)',yushang_server.yushang_manage_port)
                else:
                    logging.info('Data: %s; X-API-Key required. Admin: local /admin','loopback only' if not yushang_server.lan else 'private IPv4 LAN (HTTP)')
                yushang_server.serve_forever()
            except KeyboardInterrupt:
                pass
            finally:
                yushang_server.yushang_stop.set()
    except (OSError, UnicodeError, sqlite3.Error, ValueError) as yushang_exc:
        yushang_cli.exit(1, f"collector startup failed: {yushang_exc}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(yushang_main())

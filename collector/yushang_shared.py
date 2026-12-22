"""Per-request customer projection for trusted collector SQL, not a general SQL sandbox."""
from __future__ import annotations

import sqlite3
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from pathlib import Path


_YUSHANG_HISTORY = timedelta(days=30)
_YUSHANG_TIME_PATTERN = ('[0-9]' * 4 + '-' + '[0-9]' * 2 + '-' + '[0-9]' * 2 + 'T'
                         + ':'.join(['[0-9]' * 2] * 3) + '.' + '[0-9]' * 6 + 'Z')
_YUSHANG_PROTECTED_TABLES = frozenset(('yushang_news', 'yushang_story_members'))


def _yushang_iso(yushang_time: datetime) -> str:
    return yushang_time.isoformat(timespec='microseconds').replace('+00:00', 'Z')


def _yushang_read_only(yushang_action, yushang_name, yushang_arg, yushang_schema, yushang_origin):
    if yushang_action == sqlite3.SQLITE_READ:
        # Guard against accidentally qualifying a projected table with main.
        if (yushang_schema == 'main' and yushang_name in _YUSHANG_PROTECTED_TABLES
                and not (yushang_name == yushang_origin == 'yushang_news')):
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK
    if yushang_action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_RECURSIVE):
        return sqlite3.SQLITE_OK
    if yushang_action == sqlite3.SQLITE_FUNCTION and yushang_arg != 'load_extension':
        return sqlite3.SQLITE_OK
    if (yushang_action == sqlite3.SQLITE_PRAGMA and yushang_arg is None
            and yushang_name in ('temp_store', 'query_only', 'foreign_keys')):
        return sqlite3.SQLITE_OK
    # The caller closes the scope; it must not change TEMP state or restart the snapshot.
    return sqlite3.SQLITE_DENY


class YushangShared:
    """Open a fresh scoped snapshot; use contextlib.closing, never a shared connection pool.

    Build a new scope from the server's current allowlist for each request. The connection
    preserves other tables for fixed internal SQL; callers must vet any other response data.
    """

    def __init__(self, path: Path, keys: Iterable[str]):
        if isinstance(keys, (str, bytes)):
            raise TypeError('keys must be an iterable of source keys, not a single key')
        yushang_keys = frozenset(keys)
        if any(type(yushang_key) is not str for yushang_key in yushang_keys):
            raise TypeError('source keys must be strings')
        self._yushang_path = Path(path)
        self._yushang_keys = yushang_keys - {''}

    def connect(self) -> sqlite3.Connection:
        yushang_conn = sqlite3.connect(self._yushang_path.resolve().as_uri() + '?mode=ro',
                                       uri=True, timeout=5, isolation_level=None)
        try:
            yushang_conn.row_factory = sqlite3.Row
            yushang_conn.execute('PRAGMA foreign_keys = ON')
            yushang_conn.execute('PRAGMA temp_store = MEMORY')
            yushang_conn.execute('BEGIN')
            # Read the main schema to establish the SQLite snapshot even with no allowed keys.
            # An unmigrated archive without provenance has no distributable articles.
            yushang_has_provenance = yushang_conn.execute("""SELECT 1 FROM main.sqlite_master
                WHERE type = 'table' AND name = 'yushang_provenance'""").fetchone() is not None
            yushang_conn.execute('''CREATE TEMP TABLE yushang_story_members (
                yushang_news_seq INTEGER PRIMARY KEY, yushang_story_seq INTEGER NOT NULL,
                yushang_match_exact TEXT, yushang_match_rewrite TEXT)''')
            if self._yushang_keys and yushang_has_provenance:
                self._yushang_project(yushang_conn)
            yushang_conn.execute('''CREATE INDEX temp.yushang_shared_story_items
                ON yushang_story_members(yushang_story_seq)''')
            # Require a nonempty public ID. SQLite can otherwise reduce COUNT or
            # MAX(rowid) on the view to an unqualified main-table read, which the
            # authorizer must reject. News text stays on disk.
            yushang_conn.execute('''CREATE TEMP VIEW yushang_news AS
                SELECT n.* FROM main.yushang_news AS n JOIN temp.yushang_story_members AS m
                ON m.yushang_news_seq = n.yushang_seq WHERE n.yushang_id<>'' ''')
            yushang_conn.execute('PRAGMA query_only = ON')
            yushang_conn.set_authorizer(_yushang_read_only)
            return yushang_conn
        except BaseException:
            yushang_conn.close()
            raise

    def _yushang_project(self, yushang_conn: sqlite3.Connection) -> None:
        yushang_now = datetime.now(timezone.utc)
        yushang_conn.execute('''CREATE TEMP TABLE yushang_shared_keys (
            yushang_key TEXT COLLATE BINARY PRIMARY KEY) WITHOUT ROWID''')
        yushang_conn.executemany('INSERT INTO temp.yushang_shared_keys VALUES (?)',
                                 ((yushang_key,) for yushang_key in self._yushang_keys))
        # Only materialize integer pairs. Rank by the writer's insertion sequence, never by
        # the private anchor's text or publication date. Matching profiles are private too.
        yushang_conn.execute('''INSERT INTO temp.yushang_story_members
            (yushang_news_seq, yushang_story_seq)
            WITH yushang_visible AS (
                SELECT n.yushang_seq,
                       COALESCE(m.yushang_story_seq, n.yushang_seq) AS yushang_group
                FROM main.yushang_news AS n
                JOIN main.yushang_provenance AS p ON p.seq = n.yushang_seq
                JOIN temp.yushang_shared_keys AS k ON k.yushang_key = p.source_key COLLATE BINARY
                LEFT JOIN main.yushang_story_members AS m ON m.yushang_news_seq = n.yushang_seq
                WHERE n.yushang_published_at BETWEEN ? AND ?
                  AND n.yushang_published_at GLOB ?
                  AND p.source_key COLLATE BINARY <> ''
            )
            SELECT yushang_seq, MIN(yushang_seq) OVER (PARTITION BY yushang_group)
            FROM yushang_visible''', (_yushang_iso(yushang_now - _YUSHANG_HISTORY), _yushang_iso(yushang_now),
                                      _YUSHANG_TIME_PATTERN))
        yushang_conn.execute('DROP TABLE temp.yushang_shared_keys')

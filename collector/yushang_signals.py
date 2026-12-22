"""Local-only signal rules and hits; no network, models, or collector-side commits."""
from __future__ import annotations

import json
import re
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs


_YUSHANG_RULES = "/v1/signals/rules"
_YUSHANG_HITS = _YUSHANG_RULES + "/hits"
_YUSHANG_RULE_PATH = re.compile(_YUSHANG_RULES + r"/([1-9][0-9]{0,18})")
_YUSHANG_WINDOWS = {"30m": timedelta(minutes=30), "1d": timedelta(days=1), "3d": timedelta(days=3)}
_YUSHANG_SESSIONS = ("pre", "intra", "post", "overnight")
_YUSHANG_CST = timezone(timedelta(hours=8))
_YUSHANG_MAX_RULES = 20
_YUSHANG_TICKER = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,31}")
_YUSHANG_TIMESTAMP = re.compile(
    r"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})"
    r"(?:\.([0-9]{1,6}))?(Z|[+-][0-9]{2}:[0-5][0-9])"
)
_YUSHANG_DEFAULTS = {
    "name": "未命名规则", "window": "1d", "min_imp": 4, "direction": "all",
    "min_conf": 0, "sessions": [], "cooldown_min": 10, "daily_max": 5,
    "enabled": True, "source_report": None, "keywords": [],
}


def _yushang_now() -> datetime:
    return datetime.now(timezone.utc)


def _yushang_iso(yushang_time: datetime) -> str:
    return yushang_time.isoformat(timespec="microseconds").replace("+00:00", "Z")


def yushang_signal_init(conn: sqlite3.Connection) -> None:
    """Create only alert schema. The caller owns the transaction and commit."""
    yushang_conn = conn
    # executescript() would implicitly commit the collector's active transaction.
    yushang_conn.execute("""CREATE TABLE IF NOT EXISTS yushang_signal_rules (
        yushang_id INTEGER PRIMARY KEY AUTOINCREMENT,
        yushang_name TEXT NOT NULL,
        yushang_enabled INTEGER NOT NULL CHECK (yushang_enabled IN (0, 1)),
        yushang_definition TEXT NOT NULL
    )""")
    yushang_conn.execute("""CREATE TABLE IF NOT EXISTS yushang_signal_hits (
        yushang_id INTEGER PRIMARY KEY,
        yushang_rule_id INTEGER NOT NULL REFERENCES yushang_signal_rules(yushang_id) ON DELETE CASCADE,
        yushang_event_id TEXT NOT NULL,
        yushang_story_id TEXT NOT NULL,
        yushang_ticker TEXT NOT NULL,
        yushang_triggered_at TEXT NOT NULL,
        yushang_detail TEXT NOT NULL,
        UNIQUE (yushang_rule_id, yushang_event_id, yushang_ticker),
        UNIQUE (yushang_rule_id, yushang_story_id, yushang_ticker)
    )""")
    yushang_conn.execute("""CREATE INDEX IF NOT EXISTS yushang_signal_hits_rule_time
        ON yushang_signal_hits (yushang_rule_id, yushang_triggered_at DESC)""")
    yushang_conn.execute("""CREATE INDEX IF NOT EXISTS yushang_signal_hits_rule_ticker_time
        ON yushang_signal_hits (yushang_rule_id, yushang_ticker, yushang_triggered_at DESC)""")
    yushang_conn.execute("""CREATE INDEX IF NOT EXISTS yushang_signal_hits_time
        ON yushang_signal_hits (yushang_triggered_at DESC, yushang_id DESC)""")


def yushang_merchant_signal_init(yushang_conn):
    # Never alter or copy the personal rules or hits tables. IDs are local to each customer.
    yushang_conn.execute('''CREATE TABLE IF NOT EXISTS yushang_merchant_rules(
        yushang_id INTEGER NOT NULL,yushang_name TEXT NOT NULL,yushang_enabled INTEGER NOT NULL,
        yushang_definition TEXT NOT NULL,customer_id TEXT NOT NULL REFERENCES yushang_merchant_customers,
        PRIMARY KEY(customer_id,yushang_id))''')
    yushang_conn.execute('''CREATE TABLE IF NOT EXISTS yushang_merchant_hits(
        yushang_id INTEGER PRIMARY KEY,yushang_rule_id INTEGER NOT NULL,yushang_event_id TEXT NOT NULL,
        yushang_story_id TEXT NOT NULL,yushang_ticker TEXT NOT NULL,yushang_triggered_at TEXT NOT NULL,
        yushang_detail TEXT NOT NULL,customer_id TEXT NOT NULL,
        FOREIGN KEY(customer_id,yushang_rule_id) REFERENCES yushang_merchant_rules(customer_id,yushang_id) ON DELETE CASCADE,
        UNIQUE(customer_id,yushang_rule_id,yushang_event_id,yushang_ticker),
        UNIQUE(customer_id,yushang_rule_id,yushang_story_id,yushang_ticker))''')
    yushang_conn.execute('''CREATE TABLE IF NOT EXISTS yushang_merchant_rule_seq(
        customer_id TEXT PRIMARY KEY REFERENCES yushang_merchant_customers,next_id INTEGER NOT NULL)''')
    yushang_conn.execute('''CREATE INDEX IF NOT EXISTS yushang_merchant_hits_time
        ON yushang_merchant_hits(customer_id,yushang_triggered_at DESC,yushang_id DESC)''')
    yushang_conn.execute('''CREATE INDEX IF NOT EXISTS yushang_merchant_hits_rule_time
        ON yushang_merchant_hits(customer_id,yushang_rule_id,yushang_triggered_at DESC)''')


def yushang_merchant_signal_request(yushang_path, yushang_method, yushang_route, yushang_query, yushang_body,
                                    yushang_customer, yushang_digest, *, yushang_shared=None):
    from yushang_merchant import YushangMerchantError, yushang_merchant_session_customer
    yushang_match = _YUSHANG_RULE_PATH.fullmatch(yushang_route)
    yushang_rule_id = int(yushang_match[1]) if yushang_match else None
    if yushang_route == _YUSHANG_HITS and yushang_method == 'GET':
        yushang_floor = _yushang_iso(_yushang_now() - timedelta(minutes=_yushang_since_minutes(yushang_query)))
    elif yushang_route == _YUSHANG_RULES and yushang_method in ('GET','POST'):
        if yushang_query:
            raise ValueError('this endpoint does not accept query parameters')
        if yushang_method == 'POST':
            yushang_new = _yushang_rule(yushang_body)
    elif yushang_rule_id is not None and yushang_rule_id <= 2**63-1 and yushang_method in ('PATCH','DELETE'):
        if yushang_query:
            raise ValueError('this endpoint does not accept query parameters')
        if yushang_method == 'PATCH' and (not isinstance(yushang_body,dict) or not yushang_body):
            raise ValueError('PATCH requires a non-empty rule object')
    else:
        return None
    yushang_read = yushang_method == 'GET'
    yushang_uri = yushang_path.resolve().as_uri()+('?mode=ro' if yushang_read else '?mode=rw')
    with closing(sqlite3.connect(yushang_uri,uri=True,timeout=3)) as yushang_conn,yushang_conn:
        yushang_conn.execute('PRAGMA foreign_keys=ON')
        yushang_conn.execute('BEGIN' if yushang_read else 'BEGIN IMMEDIATE')
        # Recheck inside the same snapshot/transaction as the scoped SQL. A management
        # mutation that won the race must not be bypassed by an already admitted request.
        yushang_lease = yushang_merchant_session_customer(yushang_conn,yushang_digest,int(_yushang_now().timestamp()))
        if yushang_lease[0] != yushang_customer:
            raise YushangMerchantError(401,'invalid_session')
        if not yushang_read and not yushang_lease[6]:
            raise YushangMerchantError(403,'write_forbidden')
        if yushang_route == _YUSHANG_HITS:
            yushang_rows = yushang_conn.execute('''SELECT h.yushang_id,h.yushang_rule_id,r.yushang_name,
                h.yushang_ticker,h.yushang_triggered_at,h.yushang_detail,h.yushang_event_id,h.yushang_story_id
                FROM yushang_merchant_hits h JOIN yushang_merchant_rules r
                ON r.customer_id=h.customer_id AND r.yushang_id=h.yushang_rule_id
                WHERE h.customer_id=? AND h.yushang_triggered_at>=?
                ORDER BY h.yushang_triggered_at DESC,h.yushang_id DESC''',(yushang_customer,yushang_floor))
            yushang_visible = yushang_shared.connect() if yushang_shared is not None else None
            yushang_hits = []
            try:
                for yushang_row in yushang_rows:
                    yushang_detail = json.loads(yushang_row[5])
                    yushang_key = yushang_detail.pop('_shared_source',None)
                    yushang_story = yushang_row[7]
                    if yushang_visible is not None:
                        # Re-evaluate at delivery, even for existing leases. Do not
                        # return archived text from the former independent instance.
                        if not yushang_key:continue
                        yushang_current = yushang_visible.execute('''SELECT s.yushang_id
                            FROM yushang_news n JOIN yushang_provenance p ON p.seq=n.yushang_seq
                            JOIN yushang_story_members m ON m.yushang_news_seq=n.yushang_seq
                            JOIN yushang_news s ON s.yushang_seq=m.yushang_story_seq
                            WHERE n.yushang_id=? AND p.source_key=?''',(yushang_row[6],yushang_key)).fetchone()
                        if not yushang_current:continue
                        yushang_story = yushang_current[0]
                    yushang_hits.append({**yushang_detail,'id':yushang_row[0], 'rule_id':yushang_row[1],
                        'rule':yushang_row[2], 'ticker':yushang_row[3] or None, 'triggered_at':yushang_row[4],
                        'event_id':yushang_row[6], 'story_id':yushang_story})
                    if len(yushang_hits)==100:break
                return {'hits':yushang_hits}
            finally:
                if yushang_visible is not None:yushang_visible.close()
        if yushang_read:
            return {'rules': [_yushang_rule_row(yushang_row) for yushang_row in yushang_conn.execute('''SELECT
                yushang_id,yushang_name,yushang_enabled,yushang_definition FROM yushang_merchant_rules
                WHERE customer_id=? ORDER BY yushang_id DESC''',(yushang_customer,))]}
        if yushang_method == 'POST':
            if yushang_conn.execute('SELECT count(*) FROM yushang_merchant_rules WHERE customer_id=?',(yushang_customer,)).fetchone()[0] >= _YUSHANG_MAX_RULES:
                raise ValueError('at most 20 customer rules')
            yushang_conn.execute('''INSERT INTO yushang_merchant_rule_seq VALUES(?,2)
                ON CONFLICT(customer_id) DO UPDATE SET next_id=next_id+1''',(yushang_customer,))
            yushang_rule_id = yushang_conn.execute('SELECT next_id-1 FROM yushang_merchant_rule_seq WHERE customer_id=?',(yushang_customer,)).fetchone()[0]
            yushang_conn.execute('INSERT INTO yushang_merchant_rules VALUES(?,?,?,?,?)',
                                 (yushang_rule_id,*_yushang_rule_values(yushang_new),yushang_customer))
            return {'id':yushang_rule_id,'name':yushang_new['name']}
        yushang_row = yushang_conn.execute('''SELECT yushang_id,yushang_name,yushang_enabled,yushang_definition
            FROM yushang_merchant_rules WHERE customer_id=? AND yushang_id=?''',(yushang_customer,yushang_rule_id)).fetchone()
        if yushang_row is None:
            return None
        if yushang_method == 'DELETE':
            yushang_conn.execute('DELETE FROM yushang_merchant_rules WHERE customer_id=? AND yushang_id=?',(yushang_customer,yushang_rule_id))
            return {'deleted':yushang_rule_id}
        yushang_current = _yushang_rule_row(yushang_row)
        del yushang_current['id']
        yushang_updated = _yushang_rule(yushang_body,yushang_current)
        yushang_conn.execute('''UPDATE yushang_merchant_rules SET yushang_name=?,yushang_enabled=?,yushang_definition=?
            WHERE customer_id=? AND yushang_id=?''',(*_yushang_rule_values(yushang_updated),yushang_customer,yushang_rule_id))
        return {'id':yushang_rule_id,'enabled':yushang_updated['enabled']}


def _yushang_number(yushang_value, yushang_min: float, yushang_max: float) -> float | None:
    if type(yushang_value) in (int, float) and yushang_min <= yushang_value <= yushang_max:
        return float(yushang_value)
    return None


def _yushang_text(yushang_value) -> str:
    if isinstance(yushang_value, str) and not re.search(r"[\x00\ud800-\udfff]", yushang_value):
        return yushang_value.strip()
    return ""


def _yushang_json(yushang_value) -> str:
    return json.dumps(yushang_value, ensure_ascii=True, allow_nan=False, separators=(",", ":"))


def _yushang_rule(yushang_payload: dict | None, yushang_current: dict | None = None) -> dict:
    if not isinstance(yushang_payload, dict) or yushang_payload.keys() - _YUSHANG_DEFAULTS.keys():
        raise ValueError("expected a rule object with supported fields")
    yushang_result = {**(_YUSHANG_DEFAULTS if yushang_current is None else yushang_current), **yushang_payload}
    yushang_name = _yushang_text(yushang_result["name"])
    if not 1 <= len(yushang_name) <= 120:
        raise ValueError("name must be 1–120 characters")
    yushang_result["name"] = yushang_name
    if not isinstance(yushang_result["window"], str) or yushang_result["window"] not in _YUSHANG_WINDOWS:
        raise ValueError("window must be 30m, 1d, or 3d")
    if yushang_result["direction"] not in ("all", "up", "down"):
        raise ValueError("direction must be all, up, or down")
    for yushang_key, yushang_min, yushang_max in (("min_imp", 0, 5), ("cooldown_min", 0, 10080), ("daily_max", 1, 1000)):
        yushang_value = yushang_result[yushang_key]
        if type(yushang_value) is not int or not yushang_min <= yushang_value <= yushang_max:
            raise ValueError(f"{yushang_key} must be an integer in {yushang_min}–{yushang_max}")
    if _yushang_number(yushang_result["min_conf"], 0, 1) is None:
        raise ValueError("min_conf must be a number in 0–1")
    if type(yushang_result["enabled"]) is not bool:
        raise ValueError("enabled must be true or false")
    yushang_sessions = yushang_result["sessions"]
    if not isinstance(yushang_sessions, list) or len(yushang_sessions) > len(_YUSHANG_SESSIONS) or any(
            yushang_session not in _YUSHANG_SESSIONS for yushang_session in yushang_sessions):
        raise ValueError("sessions must contain supported session labels")
    yushang_result["sessions"] = [yushang_session for yushang_session in _YUSHANG_SESSIONS if yushang_session in yushang_sessions]
    yushang_keywords = yushang_result["keywords"]
    if not isinstance(yushang_keywords, list) or len(yushang_keywords) > 20:
        raise ValueError("keywords must be a list of at most 20 strings")
    yushang_keywords = [_yushang_text(yushang_keyword) for yushang_keyword in yushang_keywords]
    if any(not 1 <= len(yushang_keyword) <= 80 for yushang_keyword in yushang_keywords):
        raise ValueError("each keyword must be 1–80 characters")
    yushang_result["keywords"] = list(dict.fromkeys(yushang_keywords))
    yushang_report = yushang_result["source_report"]
    if yushang_report is not None:
        if not isinstance(yushang_report, dict):
            raise ValueError("source_report must be an object or null")
        try:
            if len(_yushang_json(yushang_report)) > 65536:
                raise ValueError("source_report is too large")
        except (TypeError, RecursionError) as yushang_exc:
            raise ValueError("source_report must be a JSON object") from yushang_exc
    return yushang_result


def _yushang_rule_row(yushang_row: tuple) -> dict:
    return {**json.loads(yushang_row[3]), "id": yushang_row[0], "name": yushang_row[1], "enabled": bool(yushang_row[2])}


def _yushang_rule_values(yushang_rule_data: dict) -> tuple:
    return (yushang_rule_data["name"], int(yushang_rule_data["enabled"]), _yushang_json({
        yushang_key: yushang_rule_data[yushang_key]
        for yushang_key in _YUSHANG_DEFAULTS if yushang_key not in ("name", "enabled")
    }))


def _yushang_since_minutes(yushang_query: str) -> int:
    if yushang_query == "":
        return 720
    yushang_params = parse_qs(yushang_query, keep_blank_values=True, strict_parsing=True, max_num_fields=1)
    if not yushang_params:
        return 720
    yushang_values = yushang_params.get("since_minutes", [])
    if len(yushang_values) != 1 or not re.fullmatch(r"-?[0-9]{1,10}", yushang_values[0]):
        raise ValueError("since_minutes must be an integer")
    return max(5, min(4320, int(yushang_values[0])))


def yushang_signal_request(db_path: Path, method: str, path: str, query: str, body: dict | None) -> dict | None:
    """Dispatch parsed requests. Invalid arguments raise ValueError; unknown routes return None."""
    yushang_rule_path = _YUSHANG_RULE_PATH.fullmatch(path)
    yushang_rule_id = int(yushang_rule_path[1]) if yushang_rule_path else None
    if path == _YUSHANG_RULES:
        yushang_methods = ("GET", "POST")
    elif path == _YUSHANG_HITS:
        yushang_methods = ("GET",)
    elif yushang_rule_id is not None and yushang_rule_id <= 2**63 - 1:
        yushang_methods = ("PATCH", "DELETE")
    else:
        return None
    yushang_method = method.upper()
    if yushang_method not in yushang_methods:
        return None
    if path == _YUSHANG_HITS:
        yushang_minutes = _yushang_since_minutes(query)
    elif query:
        raise ValueError("this endpoint does not accept query parameters")
    if yushang_method in ("GET", "DELETE") and body is not None:
        raise ValueError("this method does not accept a body")
    if yushang_method == "POST":
        yushang_new = _yushang_rule(body)
    if yushang_method == "PATCH" and (not isinstance(body, dict) or not body):
        raise ValueError("PATCH requires a non-empty rule object")

    # Never create a SQLite file as a side effect of a request.
    yushang_read = yushang_method == "GET"
    yushang_uri = db_path.resolve().as_uri() + ("?mode=ro" if yushang_read else "?mode=rw")
    with closing(sqlite3.connect(yushang_uri, uri=True, timeout=5)) as yushang_conn, yushang_conn:
        if path == _YUSHANG_HITS:
            yushang_floor = _yushang_iso(_yushang_now() - timedelta(minutes=yushang_minutes))
            yushang_rows = yushang_conn.execute("""SELECT h.yushang_id, h.yushang_rule_id,
                r.yushang_name, h.yushang_ticker, h.yushang_triggered_at, h.yushang_detail,
                h.yushang_event_id, h.yushang_story_id
                FROM yushang_signal_hits AS h JOIN yushang_signal_rules AS r ON r.yushang_id = h.yushang_rule_id
                WHERE h.yushang_triggered_at >= ? ORDER BY h.yushang_triggered_at DESC, h.yushang_id DESC LIMIT 100""",
                (yushang_floor,))
            return {"hits": [{**json.loads(yushang_row[5]), "id": yushang_row[0], "rule_id": yushang_row[1],
                "rule": yushang_row[2], "ticker": yushang_row[3] or None, "triggered_at": yushang_row[4],
                "event_id": yushang_row[6], "story_id": yushang_row[7]} for yushang_row in yushang_rows]}
        if yushang_read:
            return {"rules": [_yushang_rule_row(yushang_row) for yushang_row in yushang_conn.execute(
                "SELECT * FROM yushang_signal_rules ORDER BY yushang_id DESC")]}

        yushang_conn.execute("PRAGMA foreign_keys = ON")
        yushang_conn.execute("BEGIN IMMEDIATE")
        if yushang_method == "POST":
            if yushang_conn.execute("SELECT COUNT(*) FROM yushang_signal_rules").fetchone()[0] >= _YUSHANG_MAX_RULES:
                raise ValueError("at most 20 local rules")
            yushang_cursor = yushang_conn.execute("""INSERT INTO yushang_signal_rules
                (yushang_name, yushang_enabled, yushang_definition) VALUES (?, ?, ?)""", _yushang_rule_values(yushang_new))
            return {"id": yushang_cursor.lastrowid, "name": yushang_new["name"]}
        yushang_row = yushang_conn.execute("SELECT * FROM yushang_signal_rules WHERE yushang_id = ?", (yushang_rule_id,)).fetchone()
        if yushang_row is None:
            return None
        if yushang_method == "DELETE":
            yushang_conn.execute("DELETE FROM yushang_signal_rules WHERE yushang_id = ?", (yushang_rule_id,))
            return {"deleted": yushang_rule_id}
        yushang_current = _yushang_rule_row(yushang_row)
        del yushang_current["id"]
        yushang_updated = _yushang_rule(body, yushang_current)
        yushang_conn.execute("""UPDATE yushang_signal_rules SET yushang_name = ?, yushang_enabled = ?,
            yushang_definition = ? WHERE yushang_id = ?""", (*_yushang_rule_values(yushang_updated), yushang_rule_id))
        return {"id": yushang_rule_id, "enabled": yushang_updated["enabled"]}


def _yushang_published(yushang_value) -> datetime | None:
    if not isinstance(yushang_value, str):
        return None
    yushang_match = _YUSHANG_TIMESTAMP.fullmatch(yushang_value)
    if not yushang_match:
        return None
    # Python 3.10 fromisoformat needs 3 or 6 fractional digits, and no literal Z.
    yushang_base, yushang_fraction, yushang_offset = yushang_match.groups()
    try:
        return datetime.fromisoformat(yushang_base + "." + (yushang_fraction or "").ljust(6, "0") + (
            "+00:00" if yushang_offset == "Z" else yushang_offset)).astimezone(timezone.utc)
    except (ValueError, OverflowError):
        return None


def _yushang_session(yushang_published_at: datetime) -> str:
    yushang_cst = yushang_published_at.astimezone(_YUSHANG_CST)
    yushang_minute = yushang_cst.hour * 60 + yushang_cst.minute
    if 420 <= yushang_minute < 570:
        return "pre"
    if 570 <= yushang_minute < 690 or 780 <= yushang_minute < 900:
        return "intra"
    if 900 <= yushang_minute < 1380:
        return "post"
    return "overnight"


def _yushang_tickers(yushang_value) -> list[str]:
    yushang_result = []
    if isinstance(yushang_value, (list, tuple)):
        for yushang_entry in yushang_value:
            yushang_raw = _yushang_text(yushang_entry.get("code") if isinstance(yushang_entry, dict) else yushang_entry)
            if not _YUSHANG_TICKER.fullmatch(yushang_raw):
                continue
            yushang_symbol = yushang_raw.upper()
            if yushang_symbol not in yushang_result:
                yushang_result.append(yushang_symbol)
                if len(yushang_result) == 4:
                    break
    return yushang_result or [""]  # Empty storage bucket, exposed as null (never an invented ticker).


def _yushang_matches(yushang_rule_data: dict, yushang_detail: dict, yushang_age: timedelta) -> bool:
    if yushang_age > _YUSHANG_WINDOWS[yushang_rule_data["window"]]:
        return False
    yushang_min_imp = yushang_rule_data["min_imp"]
    yushang_imp = yushang_detail["importance"]
    if yushang_min_imp and (yushang_imp is None or yushang_imp < yushang_min_imp):
        return False
    yushang_direction = yushang_rule_data["direction"]
    if yushang_direction != "all" and yushang_detail["direction"] != (1 if yushang_direction == "up" else -1):
        return False
    yushang_min_conf = yushang_rule_data["min_conf"]
    yushang_conf = yushang_detail["confidence"]
    if yushang_min_conf and (yushang_conf is None or yushang_conf < yushang_min_conf):
        return False
    if yushang_rule_data["sessions"] and yushang_detail["session"] not in yushang_rule_data["sessions"]:
        return False
    yushang_title = yushang_detail["title"].casefold()
    return not yushang_rule_data["keywords"] or any(
        yushang_keyword.casefold() in yushang_title for yushang_keyword in yushang_rule_data["keywords"])


def yushang_signal_ingest(conn: sqlite3.Connection, item: dict, *, yushang_merchant=False, yushang_source_key=None) -> int:
    """Evaluate one stored article and return the number of new hits.

    Call after insertion in the same write transaction, with a caller-owned
    savepoint for alert failures. This function neither commits nor rolls back.
    """
    yushang_conn, yushang_item = conn, item
    if not isinstance(yushang_item, dict):
        return 0
    yushang_event = _yushang_text(yushang_item.get("id"))
    yushang_title = _yushang_text(yushang_item.get("title"))
    yushang_published_at = _yushang_published(yushang_item.get("published_at"))
    if not yushang_event or not yushang_title or yushang_published_at is None:
        return 0
    yushang_now = _yushang_now()
    yushang_age = yushang_now - yushang_published_at
    if yushang_age < timedelta(0) or yushang_age > _YUSHANG_WINDOWS["3d"]:
        return 0
    if yushang_merchant:
        yushang_rules = yushang_conn.execute('''SELECT r.yushang_id,r.yushang_name,r.yushang_enabled,r.yushang_definition,r.customer_id
            FROM yushang_merchant_rules r JOIN yushang_merchant_customers c USING(customer_id)
            WHERE r.yushang_enabled=1 AND c.status='active' AND (c.expires_at IS NULL OR c.expires_at>?)''',
            (int(yushang_now.timestamp()),)).fetchall()
    else:
        yushang_rules = yushang_conn.execute("SELECT * FROM yushang_signal_rules WHERE yushang_enabled = 1").fetchall()
    if not yushang_rules:
        return 0

    yushang_story = _yushang_text(yushang_item.get("story_id")) or yushang_event
    yushang_source = yushang_item.get("source")
    if not isinstance(yushang_source, dict):
        yushang_source = {}
    # A pending annotation is not evidence even if the item carries placeholders.
    yushang_pending = yushang_item.get("pending_annotation") is True
    yushang_sentiment = None if yushang_pending else _yushang_number(yushang_item.get("sentiment"), -1, 1)
    yushang_importance = None if yushang_pending else _yushang_number(yushang_item.get("importance"), 1, 5)
    yushang_confidence = None if yushang_pending else _yushang_number(
        yushang_item.get("direction_confidence", yushang_item.get("confidence")), 0, 1)
    yushang_direction = None if yushang_sentiment is None else (yushang_sentiment > 0) - (yushang_sentiment < 0)
    yushang_detail = {
        "title": yushang_title, "published_at": _yushang_iso(yushang_published_at),
        "source": {"name": _yushang_text(yushang_source.get("name")) or None,
                   "url": _yushang_text(yushang_source.get("url")) or None},
        "session": _yushang_session(yushang_published_at), "direction": yushang_direction,
        "sentiment": yushang_sentiment, "importance": yushang_importance, "confidence": yushang_confidence,
        "price_at": _yushang_number(yushang_item.get("price_at"), 0, sys.float_info.max) or None,
    }
    if yushang_merchant and yushang_source_key:
        yushang_detail['_shared_source'] = yushang_source_key
    yushang_payload = _yushang_json(yushang_detail)
    yushang_ticker_list = _yushang_tickers(yushang_item.get("verified_tickers", yushang_item.get("source_tickers", yushang_item.get("tickers"))))
    yushang_at = _yushang_iso(yushang_now)
    yushang_day_start = _yushang_iso(yushang_now.replace(hour=0, minute=0, second=0, microsecond=0))
    yushang_count = 0
    for yushang_row in yushang_rules:
        yushang_rule_data = _yushang_rule_row(yushang_row)
        if not _yushang_matches(yushang_rule_data, yushang_detail, yushang_age):
            continue
        yushang_id = yushang_rule_data["id"]
        # These SQL fragments are fixed by server mode, never by request input.
        yushang_hits_table = 'yushang_merchant_hits' if yushang_merchant else 'yushang_signal_hits'
        yushang_owner_where = 'customer_id=? AND ' if yushang_merchant else ''
        yushang_owner_args = (yushang_row[4],) if yushang_merchant else ()
        yushang_owner_column = 'customer_id,' if yushang_merchant else ''
        yushang_owner_value = '?,' if yushang_merchant else ''
        yushang_today = yushang_conn.execute(f'''SELECT COUNT(*) FROM {yushang_hits_table}
            WHERE {yushang_owner_where}yushang_rule_id = ? AND yushang_triggered_at >= ?''',
            (*yushang_owner_args,yushang_id,yushang_day_start)).fetchone()[0]
        yushang_cooldown = yushang_rule_data['cooldown_min']
        yushang_cutoff = _yushang_iso(yushang_now - timedelta(minutes=yushang_cooldown))
        for yushang_ticker in yushang_ticker_list:
            if yushang_today >= yushang_rule_data['daily_max']:
                break
            if yushang_cooldown and yushang_conn.execute(f'''SELECT 1 FROM {yushang_hits_table}
                WHERE {yushang_owner_where}yushang_rule_id=? AND yushang_ticker=? AND yushang_triggered_at>? LIMIT 1''',
                (*yushang_owner_args,yushang_id,yushang_ticker,yushang_cutoff)).fetchone():
                continue
            yushang_saved = yushang_conn.execute(f'''INSERT INTO {yushang_hits_table}
                ({yushang_owner_column}yushang_rule_id,yushang_event_id,yushang_story_id,yushang_ticker,yushang_triggered_at,yushang_detail)
                VALUES ({yushang_owner_value}?,?,?,?,?,?) ON CONFLICT DO NOTHING''',
                (*yushang_owner_args,yushang_id,yushang_event,yushang_story,yushang_ticker,yushang_at,yushang_payload)).rowcount
            yushang_today += yushang_saved
            yushang_count += yushang_saved
    return yushang_count

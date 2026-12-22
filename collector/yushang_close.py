"""A-share close observations, never certified exchange closing values.

The active collector samples only the current verified Beijing trading day, on
or after 15:00 and before midnight. Missing sections are retried that same day;
there is no historical reconstruction from live upstream responses. Reads use
only archived revisions, not the calendar network, feed, or private data.
"""
from __future__ import annotations

import json
import math
import re
import sqlite3
import threading
import time
from contextlib import closing
from datetime import date, datetime, time as yushang_time, timezone, timedelta
from pathlib import Path
from unicodedata import category as yushang_category
from urllib.parse import parse_qsl

YUSHANG_BEIJING = timezone(timedelta(hours=8), 'Asia/Shanghai')
YUSHANG_CLOSE = yushang_time(15)
YUSHANG_CACHE_SECONDS = 75
YUSHANG_RECHECK_SECONDS = 90
YUSHANG_BUDGET_SECONDS = 45
YUSHANG_START_SECONDS = 45
YUSHANG_DATE = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}\Z')
YUSHANG_ISO = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])\Z')
YUSHANG_CODE = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,31}\Z')
YUSHANG_POOLS = {'zt': '涨停池', 'zb': '炸板池', 'dt': '跌停池'}
# Contract with the fixed output basket in yushang_close_feed, without
# importing the network adapter during a history read.
YUSHANG_INDEX_CODES = frozenset(('sh000001', 'sz399001', 'sz399006', 'sh000300', 'sh000688'))
YUSHANG_LOCK = threading.Lock()
YUSHANG_RUNNING: set[Path] = set()


def _yushang_now():
    return datetime.now(timezone.utc)


def _yushang_time(yushang_value):
    if not isinstance(yushang_value, str) or not YUSHANG_ISO.fullmatch(yushang_value):
        raise ValueError('时间格式无效')
    yushang_value = re.sub(r'\.(\d{1,6})(?=Z|[+-])', lambda yushang_frac: '.' + yushang_frac[1].ljust(6, '0'), yushang_value)
    return datetime.fromisoformat(yushang_value.replace('Z', '+00:00')).astimezone(timezone.utc)


def _yushang_stamp(yushang_dt):
    return yushang_dt.astimezone(timezone.utc).isoformat(timespec='microseconds')


def _yushang_day(yushang_dt):
    return yushang_dt.astimezone(YUSHANG_BEIJING).date()


def _yushang_after_close(yushang_dt, yushang_day):
    return datetime.combine(yushang_day, YUSHANG_CLOSE, YUSHANG_BEIJING) <= yushang_dt < datetime.combine(
        yushang_day + timedelta(days=1), yushang_time(), YUSHANG_BEIJING)


def _yushang_fetch(yushang_day, yushang_deadline):
    from yushang_close_feed import yushang_fetch_close
    return yushang_fetch_close(yushang_day, yushang_deadline)


def _yushang_calendar(yushang_day):
    # Use the existing complete-year verification, not a weekday guess, macro
    # holiday, or an empty list of holiday events without coverage metadata.
    from yushang_calendar import yushang_calendar_request
    yushang_year = yushang_day.year
    yushang_from, yushang_to = f'{yushang_year}-01-01', f'{yushang_year}-12-31'
    yushang_info = yushang_calendar_request(
        f'market=cn&calendar_category=holiday&from_at={yushang_from}&to_at={yushang_to}').get('cn_holiday', {})
    if (yushang_info.get('status') == 'ok' and yushang_info.get('covered_years') == [yushang_year]
            and yushang_info.get('from_date') == yushang_from and yushang_info.get('to_date') == yushang_to):
        return yushang_info.get('closed_dates')
    return None


def _yushang_closures(yushang_days, yushang_year):
    if not isinstance(yushang_days, list) or not 7 <= len(yushang_days) <= 90:
        raise ValueError('缺少完整休市日历')
    if any(not isinstance(yushang_item, str) or not YUSHANG_DATE.fullmatch(yushang_item)
           or date.fromisoformat(yushang_item).year != yushang_year for yushang_item in yushang_days):
        raise ValueError('休市日期不符')
    if len(set(yushang_days)) != len(yushang_days):
        raise ValueError('休市日期重复')
    return sorted(yushang_days)


def _yushang_db(yushang_path, yushang_mode):
    return sqlite3.connect(f'{Path(yushang_path).resolve().as_uri()}?mode={yushang_mode}', uri=True, timeout=0.25)


def _yushang_tables(yushang_db):
    yushang_db.executescript('''
    CREATE TABLE IF NOT EXISTS yushang_close_calendar (
        year INTEGER PRIMARY KEY, checked_at TEXT NOT NULL, closures TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS yushang_close_attempt (
        id INTEGER PRIMARY KEY CHECK(id=1), last_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS yushang_close_archive (
        trade_date TEXT NOT NULL, revision INTEGER NOT NULL, observed_at TEXT NOT NULL,
        payload TEXT NOT NULL, PRIMARY KEY(trade_date, revision)
    );
    ''')


def _yushang_read_calendar(yushang_db, yushang_year):
    yushang_row = yushang_db.execute('SELECT checked_at, closures FROM yushang_close_calendar WHERE year=?',
                                     (yushang_year,)).fetchone()
    if yushang_row is None:
        return None
    try:
        return _yushang_time(yushang_row[0]), _yushang_closures(json.loads(yushang_row[1]), yushang_year)
    except (ValueError, TypeError, OverflowError, RecursionError):
        return None


def _yushang_empty(yushang_day):
    return dict(trade_date=yushang_day.isoformat(), collected_at=None, indices=[], breadth=None, sectors=[],
                sector_basis=None, zt=None, zb=None, dt=None, amount=None, amount_scope=None, amount_source=None)


def _yushang_text(yushang_value):
    if not isinstance(yushang_value, str) or len(yushang_value) > 120:
        raise ValueError('文本格式无效')
    yushang_value = yushang_value.strip(' ')
    if (not yushang_value or any(yushang_category(yushang_ch).startswith('C') for yushang_ch in yushang_value)
            or any(yushang_part in yushang_value for yushang_part in ('<', '>', '://'))):
        raise ValueError('文本格式无效')
    return yushang_value


def _yushang_code(yushang_value):
    if not isinstance(yushang_value, str) or not YUSHANG_CODE.fullmatch(yushang_value):
        raise ValueError('代码格式无效')
    return yushang_value


def _yushang_number(yushang_value, yushang_low=0, yushang_high=1e17):
    if type(yushang_value) not in (int, float) or not yushang_low <= yushang_value <= yushang_high or not math.isfinite(yushang_value):
        raise ValueError('数字格式无效')
    return yushang_value


def _yushang_count(yushang_value, yushang_low=0):
    if type(yushang_value) is not int or not yushang_low <= yushang_value <= 2**31 - 1:
        raise ValueError('计数格式无效')
    return yushang_value


def _yushang_object(yushang_value):
    if not isinstance(yushang_value, dict) or yushang_value.get('partial', False) is not False or yushang_value.get('stale', False) is not False:
        raise ValueError('响应不完整')
    return yushang_value


def _yushang_list(yushang_value, yushang_parser, yushang_max):
    if not isinstance(yushang_value, list) or len(yushang_value) > yushang_max:
        raise ValueError('数组格式无效')
    yushang_rows = [yushang_parser(_yushang_object(yushang_row)) for yushang_row in yushang_value]
    if len({yushang_row['code'] for yushang_row in yushang_rows}) != len(yushang_rows):
        raise ValueError('代码重复')
    return yushang_rows


def _yushang_sample(yushang_raw, yushang_day, yushang_end, yushang_start=None):
    """Whitelist public fields. Reject a damaged section without losing its siblings."""
    yushang_raw = _yushang_object(yushang_raw)
    yushang_out = _yushang_empty(yushang_day)
    yushang_collected = _yushang_time(yushang_raw.get('collected_at'))
    if (yushang_raw.get('trade_date') != yushang_out['trade_date'] or not _yushang_after_close(yushang_collected, yushang_day)
            or yushang_collected > yushang_end or (yushang_start is not None and yushang_collected < yushang_start.replace(microsecond=0))):
        raise ValueError('采样日期或时段无效')
    yushang_out['collected_at'] = _yushang_stamp(yushang_collected)

    def yushang_as_of(yushang_row, yushang_optional=False):
        if yushang_optional and 'as_of' in yushang_row and yushang_row['as_of'] is None:
            return None
        yushang_dt = _yushang_time(yushang_row.get('as_of'))
        if yushang_dt > yushang_collected or not _yushang_after_close(yushang_dt, yushang_day):
            raise ValueError('来源时点不符')
        return _yushang_stamp(yushang_dt)

    def yushang_point(yushang_row):
        return dict(code=_yushang_code(yushang_row.get('code')), name=_yushang_text(yushang_row.get('name')),
                    pct=_yushang_number(yushang_row.get('pct'), -100, 1e6),
                    source=_yushang_text(yushang_row.get('source')), as_of=yushang_as_of(yushang_row))

    def yushang_index(yushang_row):
        return {**yushang_point(yushang_row), 'price': _yushang_number(yushang_row.get('price'), 1e-9)}

    def yushang_sector(yushang_row):
        yushang_proxy = yushang_row.get('proxy')
        if yushang_basis == 'industry' and 'proxy' in yushang_row and yushang_proxy is None:
            return {**yushang_point(yushang_row), 'proxy': None}
        if yushang_basis != 'etf':
            raise ValueError('行业与代理证券口径混用')
        return {**yushang_point(yushang_row), 'proxy': _yushang_code(yushang_proxy)}

    def yushang_scope(yushang_row):
        return dict(source=_yushang_text(yushang_row.get('source')), scope=_yushang_text(yushang_row.get('scope')))

    def yushang_leader(yushang_row):
        return dict(code=_yushang_code(yushang_row.get('code')), name=_yushang_text(yushang_row.get('name')),
                    lbc=_yushang_count(yushang_row.get('lbc'), 1))

    try:
        yushang_out['indices'] = _yushang_list(yushang_raw.get('indices'), yushang_index, 64)
    except ValueError:
        pass
    yushang_basis = yushang_raw.get('sector_basis')
    if yushang_basis in ('industry', 'etf'):
        try:
            yushang_out['sectors'] = _yushang_list(yushang_raw.get('sectors'), yushang_sector, 512)
            if yushang_out['sectors']:
                yushang_out['sector_basis'] = yushang_basis
        except ValueError:
            pass
    try:
        yushang_breadth = _yushang_object(yushang_raw.get('breadth'))
        yushang_counts = {yushang_key: _yushang_count(yushang_breadth.get(yushang_key)) for yushang_key in ('adv', 'dec', 'flat', 'total')}
        if yushang_counts['adv'] + yushang_counts['dec'] + yushang_counts['flat'] != yushang_counts['total']:
            raise ValueError('涨跌平总数不符')
        yushang_breadth_amount = yushang_breadth.get('amount')
        yushang_out['breadth'] = {**yushang_counts, **yushang_scope(yushang_breadth), 'as_of': yushang_as_of(yushang_breadth),
                                 'amount': None if yushang_breadth_amount is None else _yushang_number(yushang_breadth_amount)}
    except ValueError:
        pass
    try:
        yushang_amount = _yushang_number(yushang_raw.get('amount'))
        yushang_amount_scope = _yushang_text(yushang_raw.get('amount_scope'))
        yushang_amount_source = _yushang_text(yushang_raw.get('amount_source'))
        yushang_out.update(amount=yushang_amount, amount_scope=yushang_amount_scope, amount_source=yushang_amount_source)
    except ValueError:
        pass
    yushang_conflicts = yushang_raw.get('pool_conflicts')
    for yushang_key in YUSHANG_POOLS:
        yushang_reason = yushang_conflicts.get(yushang_key) if isinstance(yushang_conflicts, dict) else None
        if yushang_reason == 'overlap' or (yushang_key == 'zb' and yushang_reason == 'limit_price'):
            yushang_out.setdefault('pool_conflicts', {})[yushang_key] = yushang_reason
            continue
        try:
            yushang_pool = _yushang_object(yushang_raw.get(yushang_key))
            yushang_digest = yushang_pool.get('digest')
            if not isinstance(yushang_digest, str) or not re.fullmatch(r'[0-9a-fA-F]{64}', yushang_digest):
                raise ValueError('成分摘要无效')
            yushang_total = _yushang_count(yushang_pool.get('total'))
            yushang_info = dict(total=yushang_total, **yushang_scope(yushang_pool), digest=yushang_digest.lower(),
                                as_of=yushang_as_of(yushang_pool, True))
            if yushang_key == 'zt':
                yushang_leaders = _yushang_list(yushang_pool.get('leaders'), yushang_leader, 8192)
                if (len(yushang_leaders) > yushang_total or bool(yushang_leaders) != bool(yushang_total)
                        or len({yushang_row['lbc'] for yushang_row in yushang_leaders}) > 1):
                    raise ValueError('最高连板口径不符')
                yushang_info['leaders'] = sorted(yushang_leaders, key=lambda yushang_row: yushang_row['code'])
            yushang_out[yushang_key] = yushang_info
        except ValueError:
            pass
    return yushang_out


def _yushang_identity(yushang_pool):
    if yushang_pool is None:
        return None
    return (yushang_pool['source'], yushang_pool['scope'], yushang_pool['total'], yushang_pool['digest'], yushang_pool.get('leaders'))


def _yushang_same_scope(yushang_data):
    return bool(yushang_data['zt'] is not None and yushang_data['zb'] is not None
                and yushang_data['zt']['scope'] == yushang_data['zb']['scope'])


def _yushang_merge(yushang_prior, yushang_joint, yushang_sample, yushang_witness):
    yushang_out = dict(yushang_prior)
    # An independently time-stamped section may fill a gap. A missing or
    # damaged later response cannot erase the already verified observation.
    yushang_indices = {yushang_row['code']: yushang_row for yushang_row in yushang_prior['indices']}
    for yushang_row in yushang_sample['indices']:
        yushang_existing = yushang_indices.get(yushang_row['code'])
        if yushang_existing is None or yushang_row['as_of'] >= yushang_existing['as_of']:
            yushang_indices[yushang_row['code']] = yushang_row
    yushang_out['indices'] = list(yushang_indices.values())
    yushang_basis = yushang_sample['sector_basis']
    yushang_sectors = {yushang_row['code']: yushang_row for yushang_row in yushang_sample['sectors']}
    # Sector ranks are a batch, not a union of different observations. Prefer
    # the independently verified industry rank over an ETF watchlist proxy.
    if yushang_sectors and (not yushang_prior['sectors'] or
            (yushang_basis == 'industry' and yushang_prior['sector_basis'] == 'etf') or
            (yushang_basis == yushang_prior['sector_basis'] and all(
                yushang_row['code'] in yushang_sectors and yushang_sectors[yushang_row['code']]['as_of'] >= yushang_row['as_of']
                for yushang_row in yushang_prior['sectors']))):
        yushang_out.update(sectors=yushang_sample['sectors'], sector_basis=yushang_basis)
    yushang_breadth = yushang_sample['breadth']
    if yushang_breadth and (not yushang_prior['breadth'] or yushang_breadth['as_of'] >= yushang_prior['breadth']['as_of']):
        yushang_out['breadth'] = yushang_breadth
    if yushang_sample['amount'] is not None:
        for yushang_key in ('amount', 'amount_scope', 'amount_source'):
            yushang_out[yushang_key] = yushang_sample[yushang_key]

    yushang_confirmed = set()
    yushang_conflicts = dict(yushang_prior.get('pool_conflicts', {}))
    for yushang_key in YUSHANG_POOLS:
        if yushang_key in yushang_sample.get('pool_conflicts', {}):
            yushang_out[yushang_key] = None
            yushang_conflicts[yushang_key] = yushang_sample['pool_conflicts'][yushang_key]
            if yushang_key in ('zt', 'zb'):
                yushang_joint = False
            continue
        yushang_pool = yushang_sample[yushang_key]
        if yushang_pool is None:
            continue
        yushang_id = _yushang_identity(yushang_pool)
        if yushang_id == _yushang_identity(yushang_witness.get(yushang_key)):
            yushang_confirmed.add(yushang_key)
            yushang_conflicts.pop(yushang_key, None)
            yushang_out[yushang_key] = yushang_pool
        elif yushang_out[yushang_key] is not None and yushang_id != _yushang_identity(yushang_out[yushang_key]):
            # A complete contradictory observation withdraws this pool and
            # its derived rate until stable again; the older revision remains.
            yushang_out[yushang_key] = None
            if yushang_key in ('zt', 'zb'):
                yushang_joint = False
    if yushang_conflicts:
        yushang_out['pool_conflicts'] = yushang_conflicts
    else:
        yushang_out.pop('pool_conflicts', None)
    if {'zt', 'zb'} <= yushang_confirmed:
        yushang_joint = _yushang_same_scope(yushang_out)
    elif any(yushang_prior[yushang_key] != yushang_out[yushang_key] for yushang_key in ('zt', 'zb')):
        yushang_joint = False
    return yushang_out, yushang_joint


def _yushang_archive(yushang_db, yushang_day, yushang_end):
    yushang_row = yushang_db.execute('''SELECT revision, observed_at, payload FROM yushang_close_archive
        WHERE trade_date=? AND observed_at<=? ORDER BY revision DESC LIMIT 1''',
        (yushang_day.isoformat(), _yushang_stamp(yushang_end))).fetchone()
    if yushang_row is None:
        return 0, _yushang_empty(yushang_day), False
    try:
        yushang_payload = json.loads(yushang_row[2])
        yushang_observed = _yushang_time(yushang_row[1])
        yushang_sample = _yushang_sample(yushang_payload['data'], yushang_day, yushang_observed)
        yushang_joint = yushang_payload['joint']
        if (not _yushang_after_close(yushang_observed, yushang_day) or yushang_observed > yushang_end
                or yushang_sample != yushang_payload['data'] or type(yushang_joint) is not bool
                or (yushang_joint and not _yushang_same_scope(yushang_sample))):
            raise ValueError('盘后记录已损坏')
        return yushang_row[0], yushang_sample, yushang_joint
    except (ValueError, TypeError, KeyError, OverflowError, RecursionError):
        return yushang_row[0], _yushang_empty(yushang_day), False


def _yushang_view(yushang_data, yushang_joint, yushang_revision, yushang_status, yushang_issue):
    yushang_issues = []
    yushang_conflicts = yushang_data.get('pool_conflicts', {})
    for yushang_key, yushang_reason in yushang_conflicts.items():
        yushang_issues.append('炸板池有个股盘后价不低于涨停价，未纳入统计或计算炸板率' if yushang_reason == 'limit_price'
                              else YUSHANG_POOLS[yushang_key] + '成分与其他专题池冲突，暂不统计')
    yushang_rate = None
    yushang_has_data = (yushang_data['amount'] is not None or any(yushang_data[yushang_key]
                        for yushang_key in ('indices', 'breadth', 'sectors', *YUSHANG_POOLS)))
    if yushang_joint:
        yushang_zt, yushang_zb = yushang_data['zt']['total'], yushang_data['zb']['total']
        if yushang_zt + yushang_zb > 0:
            yushang_rate = 100 * yushang_zb / (yushang_zt + yushang_zb)
    if yushang_has_data:
        if not YUSHANG_INDEX_CODES <= {yushang_item['code'] for yushang_item in yushang_data['indices']}:
            yushang_issues.append('部分基准指数缺少同日收盘时点')
        for yushang_key, yushang_label in (('breadth', '沪深涨跌平'), ('sectors', '板块')):
            if not yushang_data[yushang_key]:
                yushang_issues.append(yushang_label + '缺少同日收盘时点')
        if yushang_data['amount'] is None:
            yushang_issues.append('成交额或口径缺失')
        for yushang_key, yushang_label in YUSHANG_POOLS.items():
            if yushang_data[yushang_key] is None and yushang_key not in yushang_conflicts:
                yushang_issues.append(yushang_label + '缺失、变动或未复核')
        if not yushang_joint and yushang_data['zt'] is not None and yushang_data['zb'] is not None:
            yushang_issues.append('涨停与炸板不属同口径同批次，未计算炸板率')
        yushang_status = 'partial' if yushang_issues else 'ready'
    else:
        yushang_data['collected_at'] = None
        yushang_issues.append(yushang_issue)
    return {**yushang_data, 'status': yushang_status, 'basis': 'post_close', 'zb_rate': yushang_rate,
            'issues': yushang_issues, 'revision': yushang_revision}


def yushang_close_request(db_path, query: str, *, yushang_now=None, yushang_cutoff=None) -> dict:
    """Last 30 Beijing calendar days incl. today; optional internal as-of read."""
    if (not isinstance(query, str) or len(query) > 64 or '#' in query or re.search(r'%(?![0-9a-fA-F]{2})', query)):
        raise ValueError('收盘查询仅接受 date=YYYY-MM-DD')
    yushang_clock = _yushang_now() if yushang_now is None else yushang_now
    if yushang_clock.utcoffset() is None or (yushang_cutoff is not None and yushang_cutoff.utcoffset() is None):
        raise ValueError('时钟与截止时间须包含时区')
    yushang_today = _yushang_day(yushang_clock)
    if query:
        yushang_pairs = parse_qsl(query, keep_blank_values=True, strict_parsing=True, errors='strict', max_num_fields=1)
        if len(yushang_pairs) != 1 or yushang_pairs[0][0] != 'date' or not YUSHANG_DATE.fullmatch(yushang_pairs[0][1]):
            raise ValueError('收盘查询仅接受 date=YYYY-MM-DD')
        yushang_day = date.fromisoformat(yushang_pairs[0][1])
    else:
        yushang_day = yushang_today
    if not 0 <= (yushang_today - yushang_day).days < 30:
        raise ValueError('收盘查询仅支持最近30个北京时间自然日')
    yushang_end = min(yushang_clock, yushang_cutoff) if yushang_cutoff is not None else yushang_clock
    yushang_empty = _yushang_empty(yushang_day)
    if yushang_day.weekday() >= 5:
        return _yushang_view(yushang_empty, False, 0, 'unavailable', '周末休市')
    yushang_revision, yushang_data, yushang_joint = 0, yushang_empty, False
    yushang_calendar = None
    try:
        with closing(_yushang_db(db_path, 'ro')) as yushang_db:
            yushang_calendar = _yushang_read_calendar(yushang_db, yushang_day.year)
            yushang_revision, yushang_data, yushang_joint = _yushang_archive(yushang_db, yushang_day, yushang_end)
    except sqlite3.Error:
        pass
    if yushang_calendar and yushang_calendar[0] <= yushang_end and yushang_day.isoformat() in yushang_calendar[1]:
        return _yushang_view(yushang_empty, False, 0, 'unavailable', '交易所休市')
    yushang_status, yushang_issue = 'unavailable', '该日无可用盘后留档，不使用其他交易日代替'
    if yushang_day == _yushang_day(yushang_end):
        if not _yushang_after_close(yushang_end, yushang_day):
            yushang_status, yushang_issue = 'pending', '北京时间尚未收盘'
        elif yushang_calendar and _yushang_day(yushang_calendar[0]) == yushang_day and yushang_calendar[0] <= yushang_end:
            yushang_status, yushang_issue = 'pending', '已收盘，等待可用盘后样本及复核'
        else:
            yushang_issue = '交易日历待核验或尚无盘后留档'
    return _yushang_view(yushang_data, yushang_joint, yushang_revision, yushang_status, yushang_issue)


def _yushang_interval(yushang_clock, yushang_prior, yushang_joint, yushang_witness):
    yushang_local = yushang_clock.astimezone(YUSHANG_BEIJING).time()
    # An unconfirmed usable candidate gets the first polling slot beyond
    # the cache TTL, even after a late startup. Ready snapshots don't churn.
    if (any(yushang_witness.get(yushang_key) is not None
            and _yushang_identity(yushang_witness[yushang_key]) != _yushang_identity(yushang_prior[yushang_key])
            for yushang_key in YUSHANG_POOLS)
            or not yushang_joint and yushang_witness and _yushang_same_scope(yushang_witness)):
        return YUSHANG_CACHE_SECONDS
    yushang_ready = _yushang_view(dict(yushang_prior), yushang_joint, 0, 'pending', '')['status'] == 'ready'
    if yushang_ready:
        return 1800 if yushang_local >= yushang_time(16, 10) else 900
    return 300 if yushang_local >= yushang_time(15, 10) else YUSHANG_CACHE_SECONDS


class YushangClose:
    """One background scheduler per canonical local database path per process.

    Inject yushang_now (aware UTC clock), yushang_monotonic, yushang_fetch
    (day ISO, monotonic deadline), and yushang_calendar (date to verified annual
    closure list or None). Tests may call yushang_tick() synchronously; production
    should only call start() and signal the existing stop_event on shutdown.
    busy covers calendar and market network I/O through the archive commit.
    """

    def __init__(self, db_path, stop_event, paused, *, yushang_now=_yushang_now,
                 yushang_monotonic=time.monotonic, yushang_fetch=_yushang_fetch,
                 yushang_calendar=_yushang_calendar):
        self.yushang_path = Path(db_path).resolve()
        self.yushang_stop = stop_event
        self.yushang_paused = paused
        self.yushang_now = yushang_now
        self.yushang_monotonic = yushang_monotonic
        self.yushang_fetch = yushang_fetch
        self.yushang_calendar = yushang_calendar
        self.yushang_thread = None
        self.yushang_tick_lock = threading.Lock()
        self.yushang_busy = threading.Event()
        self.yushang_start_after = -math.inf
        self.yushang_last_wall = None
        self.yushang_witness = None
        self.yushang_next_calendar = -math.inf
        self.yushang_next_fetch = -math.inf

    @property
    def busy(self):
        return self.yushang_busy.is_set()

    def start(self):
        with YUSHANG_LOCK:
            if self.yushang_stop.is_set() or self.yushang_path in YUSHANG_RUNNING:
                return False
            self.yushang_start_after = self.yushang_monotonic() + YUSHANG_START_SECONDS
            YUSHANG_RUNNING.add(self.yushang_path)
            self.yushang_thread = threading.Thread(target=self._yushang_run, name='yushang-close', daemon=True)
            try:
                self.yushang_thread.start()
            except Exception:
                YUSHANG_RUNNING.remove(self.yushang_path)
                raise
            return True

    def _yushang_run(self):
        try:
            while not self.yushang_stop.is_set():
                self.yushang_tick()
                self.yushang_stop.wait(15)
        finally:
            with YUSHANG_LOCK:
                YUSHANG_RUNNING.remove(self.yushang_path)

    def _yushang_active(self):
        return not self.yushang_stop.is_set() and not self.yushang_paused()

    def _yushang_wall(self):
        yushang_clock = self.yushang_now()
        if yushang_clock.utcoffset() is None:
            raise ValueError('时钟须包含时区')
        if self.yushang_last_wall is not None and yushang_clock < self.yushang_last_wall:
            self.yushang_witness = None
            return None
        self.yushang_last_wall = yushang_clock
        return yushang_clock

    def yushang_tick(self):
        if not self.yushang_tick_lock.acquire(blocking=False):
            return False
        try:
            if self.yushang_monotonic() < self.yushang_start_after or self.yushang_stop.is_set():
                return False
            # Publish busy before the last pause decision: an updater may
            # pause and drain while a request or a SQLite commit is in flight.
            self.yushang_busy.set()
            return self._yushang_tick()
        except (sqlite3.Error, OSError, ValueError, OverflowError):
            return False
        finally:
            self.yushang_busy.clear()
            self.yushang_tick_lock.release()

    def _yushang_tick(self):
        if not self._yushang_active():
            self.yushang_witness = None
            return False
        yushang_clock = self._yushang_wall()
        if yushang_clock is None:
            return False
        yushang_day = _yushang_day(yushang_clock)
        if yushang_day.weekday() >= 5 or not _yushang_after_close(yushang_clock, yushang_day):
            self.yushang_witness = None
            return False
        yushang_iso = yushang_day.isoformat()
        if self.yushang_monotonic() < self.yushang_next_fetch:
            return False
        with closing(_yushang_db(self.yushang_path, 'rw')) as yushang_db:
            _yushang_tables(yushang_db)
            yushang_last = yushang_db.execute('SELECT last_at FROM yushang_close_attempt WHERE id=1').fetchone()
            if yushang_last and yushang_clock <= _yushang_time(yushang_last[0]):
                return False
            yushang_cal = _yushang_read_calendar(yushang_db, yushang_day.year)
            if yushang_cal and yushang_cal[0] > yushang_clock:
                return False
            if not yushang_cal or _yushang_day(yushang_cal[0]) != yushang_day:
                if self.yushang_monotonic() < self.yushang_next_calendar or not self._yushang_active():
                    return False
                self.yushang_next_calendar = self.yushang_monotonic() + 300
                try:
                    yushang_days = _yushang_closures(self.yushang_calendar(yushang_day), yushang_day.year)
                except Exception:
                    return False  # Never assume that an unverified weekday traded.
                yushang_clock = self._yushang_wall()
                if yushang_clock is None or not self._yushang_active() or not _yushang_after_close(yushang_clock, yushang_day):
                    return False
                with yushang_db:
                    yushang_db.execute('BEGIN IMMEDIATE')
                    if not self._yushang_active():
                        return False
                    yushang_db.execute('''INSERT INTO yushang_close_calendar VALUES (?,?,?)
                        ON CONFLICT(year) DO UPDATE SET checked_at=excluded.checked_at, closures=excluded.closures
                        WHERE yushang_close_calendar.checked_at <= excluded.checked_at''',
                        (yushang_day.year, _yushang_stamp(yushang_clock), json.dumps(yushang_days)))
                yushang_cal = (yushang_clock, yushang_days)
            if yushang_iso in yushang_cal[1] or not self._yushang_active():
                return False

            with yushang_db:
                yushang_db.execute('BEGIN IMMEDIATE')
                yushang_last = yushang_db.execute('SELECT last_at FROM yushang_close_attempt WHERE id=1').fetchone()
                yushang_clock = self._yushang_wall()
                if yushang_clock is None or not _yushang_after_close(yushang_clock, yushang_day) or not self._yushang_active():
                    return False
                yushang_revision, yushang_prior, yushang_joint = _yushang_archive(yushang_db, yushang_day, yushang_clock)
                yushang_candidate = (self.yushang_witness[2] if self.yushang_witness is not None
                                      and _yushang_day(self.yushang_witness[1]) == yushang_day else {})
                yushang_interval = _yushang_interval(yushang_clock, yushang_prior, yushang_joint, yushang_candidate)
                if yushang_last and (yushang_clock - _yushang_time(yushang_last[0])).total_seconds() <= yushang_interval:
                    return False
                yushang_start = _yushang_stamp(yushang_clock)
                if not self._yushang_active():
                    return False
                yushang_db.execute('INSERT INTO yushang_close_attempt VALUES (1,?) ON CONFLICT(id) DO UPDATE SET last_at=excluded.last_at', (yushang_start,))

            yushang_mono = self.yushang_monotonic()
            yushang_deadline = yushang_mono + YUSHANG_BUDGET_SECONDS
            yushang_raw = None
            try:
                if self._yushang_active():
                    yushang_raw = self.yushang_fetch(yushang_iso, yushang_deadline)
            except Exception:
                pass  # Upstream errors are not public data. Retry only in schedule.
            yushang_finished = self.yushang_monotonic()
            self.yushang_next_fetch = yushang_finished + YUSHANG_RECHECK_SECONDS
            yushang_end = self._yushang_wall()
            if (yushang_end is None or not self._yushang_active() or not _yushang_after_close(yushang_end, yushang_day)
                    or not yushang_mono <= yushang_finished <= yushang_deadline):
                self.yushang_witness = None
                return False
            with yushang_db:
                yushang_db.execute('BEGIN IMMEDIATE')
                if not self._yushang_active():
                    self.yushang_witness = None
                    return False
                yushang_updated = yushang_db.execute('UPDATE yushang_close_attempt SET last_at=? WHERE id=1 AND last_at=?',
                                                      (_yushang_stamp(yushang_end), yushang_start))
                if yushang_updated.rowcount != 1:
                    self.yushang_witness = None
                    return False
                yushang_previous, self.yushang_witness = self.yushang_witness, None
                try:
                    yushang_new = _yushang_sample(yushang_raw, yushang_day, yushang_end, yushang_clock)
                except (ValueError, OverflowError):
                    return False
                yushang_witness = {}
                # Witnesses are intentionally process-local. Neither a restart
                # nor a wall-clock step can turn a cached first sample into two.
                if yushang_previous is not None:
                    yushang_old_mono, yushang_old_end, yushang_old = yushang_previous
                    if (_yushang_day(yushang_old_end) == yushang_day and yushang_mono - yushang_old_mono > YUSHANG_CACHE_SECONDS
                            and (yushang_clock - yushang_old_end).total_seconds() > YUSHANG_CACHE_SECONDS):
                        yushang_witness = yushang_old
                yushang_out, yushang_confirmed = _yushang_merge(yushang_prior, yushang_joint, yushang_new, yushang_witness)
                if not self._yushang_active():
                    self.yushang_witness = None
                    return False
                if yushang_out != yushang_prior or yushang_confirmed != yushang_joint:
                    yushang_out['collected_at'] = yushang_new['collected_at']
                    yushang_db.execute('INSERT INTO yushang_close_archive VALUES (?,?,?,?)',
                        (yushang_iso, yushang_revision + 1, _yushang_stamp(yushang_end),
                         json.dumps({'data': yushang_out, 'joint': yushang_confirmed}, ensure_ascii=False, allow_nan=False)))
            self.yushang_witness = (yushang_finished, yushang_end, yushang_new)
            return True

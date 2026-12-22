"""Fixed anonymous external quote feeds for one briefing. Never downloads news."""
from __future__ import annotations

from datetime import datetime, time as yushang_clock, timedelta, timezone
from http.client import HTTPException
import math
import re
import time
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from yushang_markets import _yushang_quote_time, _yushang_transfer
from yushang_rss import yushang_decode_legacy

_YUSHANG_CN = timezone(timedelta(hours=8))
YUSHANG_BOARD = {
    'sh000001': ('上证指数', 'A股'), 'sz399001': ('深证成指', 'A股'), 'sz399006': ('创业板指', 'A股'),
    'hkHSI': ('恒生指数', '港股'), 'hkHSCEI': ('恒生国企指数', '港股'),
    'us.DJI': ('道琼斯工业指数', '美股'), 'us.IXIC': ('纳斯达克综合指数', '美股'),
    'us.INX': ('标普500指数', '美股'), 'usNVDA': ('英伟达', '美股'),
    'usAAPL': ('苹果', '美股'), 'usTSLA': ('特斯拉', '美股'),
}
YUSHANG_MACROS = {
    'DINIW': ('美元指数', '点'), 'fx_susdcnh': ('美元兑离岸人民币', 'CNH/USD'),
    'hf_CL': ('WTI原油期货', '美元/桶'), 'hf_GC': ('COMEX黄金期货', '美元/金衡盎司'),
}
_YUSHANG_SINA = 'https://hq.sinajs.cn/list=' + ','.join(YUSHANG_MACROS)
_YUSHANG_TENCENT = 'https://qt.gtimg.cn/q='
YUSHANG_US_EQUITIES = tuple(yushang_key for yushang_key in YUSHANG_BOARD if yushang_key.startswith('us') and not yushang_key.startswith('us.'))


class _YushangNoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *yushang_args, **yushang_kwargs):
        return None


def _yushang_sina_get(yushang_deadline):
    yushang_left = yushang_deadline - time.monotonic()
    if yushang_left <= 0:
        raise RuntimeError('公开行情请求超时')
    # Exact URL and headers; no proxy, redirect, cookie jar or user configuration.
    yushang_req = Request(_YUSHANG_SINA, headers={'User-Agent': 'Antitone-Selfhosted/1.0 (public market data)',
                         'Referer': 'https://finance.sina.com.cn/', 'Accept-Encoding': 'identity'})
    with build_opener(ProxyHandler({}), _YushangNoRedirect()).open(yushang_req, timeout=min(3, yushang_left)) as yushang_res:
        yushang_raw = bytearray()
        while len(yushang_raw) <= 16384 and time.monotonic() < yushang_deadline:
            yushang_chunk = yushang_res.read1(min(4096, 16385 - len(yushang_raw)))
            if not yushang_chunk:
                if yushang_res.status == 200 and yushang_res.length in (None, 0):
                    return bytes(yushang_raw)
                break
            yushang_raw.extend(yushang_chunk)
    raise RuntimeError('公开外盘响应不完整')


def _yushang_positive(yushang_raw):
    yushang_value = float(yushang_raw)
    if not math.isfinite(yushang_value) or not 0 < yushang_value <= 10**8:
        raise ValueError('非有效行情数值')
    return yushang_value


def _yushang_board_stamp(yushang_raw, yushang_code):
    yushang_at = _yushang_quote_time(yushang_raw, yushang_code)
    if yushang_at or not yushang_code.startswith('us') or not re.fullmatch(r'20[0-9]{2}-[0-9]{2}-[0-9]{2} 1[678]:[0-9]{2}:[0-9]{2}', yushang_raw):
        return yushang_at
    # Some standalone Windows Python installations have no IANA tzdata. At the permitted
    # post-close hours there is no ambiguity on US DST transition days (post-2007 rules).
    try:
        yushang_at = datetime.fromisoformat(yushang_raw)
        if yushang_at.year < 2007:
            return None
        yushang_march = yushang_at.date().replace(month=3, day=1)
        yushang_nov = yushang_at.date().replace(month=11, day=1)
        yushang_dst = (yushang_march + timedelta(days=(6 - yushang_march.weekday()) % 7 + 7) <= yushang_at.date()
                       < yushang_nov + timedelta(days=(6 - yushang_nov.weekday()) % 7))
        return yushang_at.replace(tzinfo=timezone(timedelta(hours=-4 if yushang_dst else -5)))
    except ValueError:
        return None


def _yushang_parse_board(yushang_text, yushang_cutoff, yushang_wall, yushang_kind):
    yushang_rows = {}
    yushang_conflicts = set()
    yushang_asof = min(yushang_cutoff, yushang_wall)
    yushang_day = yushang_asof.astimezone(_YUSHANG_CN).date()
    for yushang_line in yushang_text.splitlines():
        yushang_found = re.fullmatch(r'v_([a-zA-Z0-9.]+)="([^"\r\n]*)";?', yushang_line.strip())
        if not yushang_found or yushang_found[1] not in YUSHANG_BOARD:
            continue
        yushang_code, yushang_parts = yushang_found[1], yushang_found[2].split('~')
        if len(yushang_parts) < 35:
            continue
        yushang_name, yushang_market = YUSHANG_BOARD[yushang_code]
        yushang_inner = yushang_parts[2].lstrip('.').split('.', 1)[0]
        if yushang_inner != yushang_code[2:].lstrip('.'):
            continue
        yushang_ts = _yushang_board_stamp(yushang_parts[30], yushang_code)
        if not yushang_ts or not timedelta(0) <= yushang_asof - yushang_ts <= timedelta(days=5):
            continue
        yushang_cn = yushang_ts.astimezone(_YUSHANG_CN)
        if yushang_market == '美股':
            # Do not use an earlier, still-forming US session or label a vendor snapshot official close.
            if yushang_ts.weekday() >= 5 or not yushang_clock(16) <= yushang_ts.time() <= yushang_clock(18):
                continue
            yushang_basis = '美东常规交易结束后的来源快照（非交易所终值）'
        elif yushang_cn.date() == yushang_day:
            if yushang_kind == 'premarket' or yushang_cn.weekday() >= 5:
                continue
            if yushang_kind == 'midday' and not yushang_clock(11, 25) <= yushang_cn.time() < yushang_clock(13):
                continue
            if yushang_kind == 'postmarket' and not yushang_clock(16 if yushang_market == '港股' else 15) <= yushang_cn.time() <= yushang_clock(18):
                continue
            yushang_basis = '午间指数来源快照（非当日收盘）' if yushang_kind == 'midday' else '当日指数盘后来源快照（非归档收盘）'
        else:
            if yushang_cn.weekday() >= 5 or not yushang_clock(16 if yushang_market == '港股' else 15) <= yushang_cn.time() <= yushang_clock(18):
                continue
            yushang_basis = '前交易日盘后来源快照（非交易所终值）'
        try:
            yushang_price, yushang_prev = map(_yushang_positive, yushang_parts[3:5])
        except ValueError:
            continue
        yushang_body = dict(code=yushang_code, name=yushang_name, market=yushang_market, price=yushang_price,
                           pct=round((yushang_price / yushang_prev - 1) * 100, 3), basis=yushang_basis)
        if yushang_code in yushang_rows and yushang_rows[yushang_code] != (yushang_ts, yushang_body):
            yushang_conflicts.add(yushang_code)
        yushang_rows[yushang_code] = (yushang_ts, yushang_body)
    return {yushang_key: yushang_value for yushang_key, yushang_value in yushang_rows.items() if yushang_key not in yushang_conflicts}


def _yushang_parse_sina(yushang_text, yushang_cutoff, yushang_wall):
    yushang_rows = {}
    yushang_conflicts = set()
    yushang_asof = min(yushang_cutoff, yushang_wall)
    for yushang_line in yushang_text.splitlines():
        yushang_found = re.fullmatch(r'var hq_str_([a-zA-Z0-9_]+)="([^"\r\n]*)";', yushang_line.strip())
        if not yushang_found or yushang_found[1] not in YUSHANG_MACROS:
            continue
        yushang_code, yushang_parts = yushang_found[1], yushang_found[2].split(',')
        try:
            if yushang_code.startswith('hf_'):
                yushang_day, yushang_time, yushang_px, yushang_prev_raw = (yushang_parts[yushang_idx] for yushang_idx in (12, 6, 0, 7))
                yushang_basis = '来源时点快照；涨跌按来源昨结算'
            elif yushang_code == 'DINIW' and len(yushang_parts) == 11:
                yushang_day, yushang_time, yushang_px, yushang_prev_raw = (yushang_parts[yushang_idx] for yushang_idx in (10, 0, 1, 5))
                yushang_basis = '来源时点快照；涨跌按来源昨收'
            elif yushang_code == 'fx_susdcnh' and len(yushang_parts) >= 18:
                yushang_day, yushang_time, yushang_px, yushang_prev_raw = (yushang_parts[yushang_idx] for yushang_idx in (-1, 0, 1, 5))
                yushang_basis = '来源时点快照；涨跌按来源昨收'
            else:
                continue
            if not re.fullmatch(r'20[0-9]{2}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}', yushang_day + ' ' + yushang_time):
                continue
            # These named Sina wires publish date plus China wall clock, not a futures exchange session date.
            yushang_ts = datetime.fromisoformat(yushang_day + 'T' + yushang_time).replace(tzinfo=_YUSHANG_CN)
            if not timedelta(0) <= yushang_asof - yushang_ts <= timedelta(hours=8):
                continue
            yushang_price, yushang_prev = map(_yushang_positive, (yushang_px, yushang_prev_raw))
        except (IndexError, ValueError):
            continue
        yushang_name, yushang_unit = YUSHANG_MACROS[yushang_code]
        yushang_body = dict(code=yushang_code, name=yushang_name, unit=yushang_unit, price=yushang_price,
                            pct=round((yushang_price / yushang_prev - 1) * 100, 3), basis=yushang_basis)
        if yushang_code in yushang_rows and yushang_rows[yushang_code] != (yushang_ts, yushang_body):
            yushang_conflicts.add(yushang_code)
        yushang_rows[yushang_code] = (yushang_ts, yushang_body)
    return {yushang_key: yushang_value for yushang_key, yushang_value in yushang_rows.items() if yushang_key not in yushang_conflicts}


def yushang_global_board(yushang_cutoff, yushang_wall, yushang_kind, yushang_deadline, *, yushang_us_equities=()):
    yushang_allowed = tuple(yushang_key for yushang_key in YUSHANG_BOARD
                          if yushang_key not in YUSHANG_US_EQUITIES or yushang_key in yushang_us_equities)
    yushang_raw = _yushang_transfer(_YUSHANG_TENCENT + ','.join(yushang_allowed), yushang_deadline)
    return {yushang_key: yushang_row for yushang_key, yushang_row in
            _yushang_parse_board(yushang_decode_legacy(yushang_raw, 'gb18030'), yushang_cutoff, yushang_wall, yushang_kind).items()
            if yushang_key in yushang_allowed}


def yushang_global_macro(yushang_cutoff, yushang_wall, yushang_deadline):
    try:
        yushang_raw = _yushang_sina_get(yushang_deadline)
        return _yushang_parse_sina(yushang_decode_legacy(yushang_raw, 'gb18030'), yushang_cutoff, yushang_wall)
    except (OSError, HTTPException) as yushang_exc:
        raise RuntimeError('公开外盘响应不可用') from yushang_exc

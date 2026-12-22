"""Per-brief read-only tools. The caller supplies the complete authorized news manifest."""
from __future__ import annotations

from collections import OrderedDict
from copy import deepcopy
from datetime import date, datetime, time as yushang_clock, timedelta, timezone
from email.utils import parsedate_to_datetime
from http.client import HTTPException
import json
import math
import re
import sqlite3
from threading import Lock
import time
from urllib.parse import urlsplit
from urllib.request import Request
from unicodedata import normalize

import yushang_calendar as yushang_cal
import yushang_markets as yushang_mkt
from yushang_brief_agent import _YUSHANG_BUDGET_SECONDS
from yushang_brief_global import YUSHANG_BOARD, YUSHANG_MACROS, YUSHANG_US_EQUITIES, yushang_global_board, yushang_global_macro

_YUSHANG_CN = timezone(timedelta(hours=8))
_YUSHANG_SKIP = (ImportError, OSError, HTTPException, ValueError, RuntimeError, sqlite3.Error, OverflowError)
_YUSHANG_REFS = re.compile(r'N(?:0[1-9]|[1-9][0-9])\Z')
_YUSHANG_URL = re.compile(
    r'(?:[a-z][a-z0-9+.-]{1,20}://|//|www\.|(?:https?|ftp|file|mailto|news|data|javascript|ssh)\s*[:：]'
    r'|(?:[a-z0-9-]+\.)+(?:com|cn|org|net|io|cc|gov|edu|local|internal|example|test|invalid)(?![a-z]))'
    r'[^\s<>"\[\]`，。；、（）)]*', re.I)
_YUSHANG_TICKERS = re.compile(
    r'(?<![A-Za-z0-9])(?:(?:SH|SZ)\d{6}|\d{6}\.(?:SH|SZ))(?![A-Za-z0-9])'
    r'|(?:[（(]\s*|(?:证券|股票|个股)?代码\s*[：:]\s*)([036]\d{5})(?![0-9])', re.I | re.ASCII)
_YUSHANG_US_TICKER = re.compile(r'(?<![A-Za-z0-9])(?:US[ .-]?(NVDA|AAPL|TSLA)|NASDAQ\s*[:：]\s*(NVDA|AAPL|TSLA)|\$\s*(NVDA|AAPL|TSLA)|[（(]\s*(NVDA|AAPL|TSLA)\s*[)）])(?![A-Za-z0-9])', re.I | re.ASCII)
_YUSHANG_TAGS = {
    's.semiconductor': ('半导体', r'半导体|芯片|晶圆|\bsemiconductors?\b'),
    's.energy': ('能源', r'石油|原油|油气|电力|煤炭|\b(?:crude oil|natural gas)\b'),
    's.finance': ('金融', r'银行|保险|券商|证券业|\b(?:banks?|insurers?)\b'),
    's.healthcare': ('医药', r'医药|药企|新药|疫苗|\b(?:pharma|biotech)\b'),
    's.vehicle': ('汽车', r'汽车|车企|新能源汽车|\b(?:automakers?|electric vehicles?)\b'),
    's.metals': ('金属', r'稀土|有色金属|铜价|金价|铝价|铝业|\b(?:rare earths?|gold prices?)\b'),
    's.property': ('房地产', r'房地产|楼市|房企|住宅|\breal estate\b'),
    's.consumer': ('消费', r'白酒|食品饮料|零售|消费品|\bretail sales\b'),
    't.ai': ('AI与算力', r'人工智能|大模型|算力|数据中心|光模块|\b(?:AI|data cent[er]+s?)\b'),
    't.rates': ('货币政策', r'降息|加息|央行|美联储|国债收益率|\b(?:Fed|FOMC|rate cut|rate hike)\b'),
    't.trade': ('贸易政策', r'关税|出口管制|贸易协定|\b(?:tariffs?|export controls?)\b'),
    't.robot': ('机器人', r'机器人|具身智能|\b(?:robots?|robotics)\b'),
    't.battery': ('电池与储能', r'固态电池|锂电|储能|\b(?:energy storage|batter(?:y|ies))\b'),
    't.deal': ('并购重组', r'并购|收购|重组|\b(?:mergers?|acquisitions?|takeovers?)\b'),
    't.earnings': ('财报与业绩', r'财报|业绩|净利润|营收|\b(?:earnings|net profit)\b'),
}
_YUSHANG_TAG_RX = {yushang_key: re.compile(yushang_row[1], re.I | re.ASCII) for yushang_key, yushang_row in _YUSHANG_TAGS.items()}
_YUSHANG_SYMBOL_ARG = dict(type='string', description='本期新闻明确写出的沪深 A 股代码；先查 evidence_groups 或 evidence_timeline。', maxLength=9)
_YUSHANG_FIELDS = {
    'bars': ('open', 'high', 'low', 'close', 'volume'),
    'financials': ('revenue', 'net_profit', 'revenue_yoy', 'net_profit_yoy', 'gross_margin', 'roe', 'eps'),
}
_YUSHANG_MAX_REPLY = 6000
_YUSHANG_MAX_TOTAL = 24000
_YUSHANG_CACHE_BYTES = 24000
_YUSHANG_QUERY_TIME = 7.0
_YUSHANG_MINUTE = timedelta(minutes=1)


def _yushang_time(yushang_raw):
    if isinstance(yushang_raw, datetime):
        yushang_at = yushang_raw
    elif isinstance(yushang_raw, str) and len(yushang_raw) <= 40:
        try:
            yushang_at = datetime.fromisoformat(yushang_raw.replace('Z', '+00:00'))
        except ValueError:
            return None
    else:
        return None
    return yushang_at if yushang_at.utcoffset() is not None else None


def _yushang_day(yushang_value):
    if isinstance(yushang_value, str) and re.fullmatch(r'(?:18|19|20)[0-9]{2}-[0-9]{2}-[0-9]{2}', yushang_value):
        try:
            return date.fromisoformat(yushang_value)
        except ValueError:
            pass
    return None


def _yushang_now():
    return datetime.now(timezone.utc)


def _yushang_iso(yushang_at):
    return (yushang_at.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z') if yushang_at else None)


def _yushang_text(yushang_value, yushang_limit=80):
    if not isinstance(yushang_value, str):
        return ''
    yushang_clean = ''.join(yushang_c if yushang_c.isprintable() else ' ' for yushang_c in normalize('NFKC', yushang_value[:1800]))
    yushang_clean = _YUSHANG_URL.sub(' ', yushang_clean)
    yushang_clean = re.sub(r'<[^>]{0,300}>', ' ', yushang_clean).replace('<', ' ').replace('>', ' ')
    return ' '.join(yushang_clean.split())[:yushang_limit]


def _yushang_num(yushang_value, yushang_min=-10**18, yushang_max=10**18):
    if type(yushang_value) not in (int, float) or not yushang_min <= yushang_value <= yushang_max or not math.isfinite(yushang_value):
        return None
    return yushang_value


def _yushang_sym(yushang_value):
    if not isinstance(yushang_value, str) or not re.fullmatch(r'(?:SH|SZ)?[0-9]{6}|[0-9]{6}\.(?:SH|SZ)', yushang_value, re.I):
        return None
    yushang_value = yushang_value.lower()
    yushang_code = yushang_value[:6] if '.' in yushang_value else yushang_value[-6:]
    yushang_market = yushang_mkt._yushang_equity_market(yushang_code)
    yushang_symbol = yushang_market + yushang_code if yushang_market in ('sh', 'sz') else None
    if yushang_symbol and yushang_value in (yushang_code, yushang_symbol, yushang_code + '.' + yushang_market):
        return yushang_symbol
    return None


def _yushang_news(yushang_items, yushang_cutoff):
    yushang_rows = {}
    for yushang_item in yushang_items[:64]:
        if not isinstance(yushang_item, dict):
            continue
        yushang_ref = yushang_item.get('ref')
        yushang_at = _yushang_time(yushang_item.get('published_at'))
        yushang_title = _yushang_text(yushang_item.get('title'), 160)
        if (not isinstance(yushang_ref, str) or not _YUSHANG_REFS.fullmatch(yushang_ref) or yushang_ref in yushang_rows
                or not yushang_at or yushang_at > yushang_cutoff or not yushang_title):
            continue
        yushang_excerpt = _yushang_text(yushang_item.get('excerpt'), 380)
        yushang_combined = yushang_title + ' ' + yushang_excerpt
        yushang_codes = sorted({yushang_sym for yushang_m in _YUSHANG_TICKERS.finditer(yushang_combined)
            if (yushang_sym := _yushang_sym(yushang_m[1] or yushang_m[0]))})[:6]
        yushang_tags = [yushang_key for yushang_key, yushang_rx in _YUSHANG_TAG_RX.items() if yushang_rx.search(yushang_combined)]
        yushang_rows[yushang_ref] = dict(ref=yushang_ref, title=yushang_title, excerpt=yushang_excerpt,
            source=_yushang_text(yushang_item.get('source'), 60) or '本期输入新闻', published_at=_yushang_iso(yushang_at),
            tickers=yushang_codes, tags=yushang_tags, us_tickers=sorted({'us' + next(yushang_part for yushang_part in yushang_match.groups() if yushang_part).upper()
                       for yushang_match in _YUSHANG_US_TICKER.finditer(yushang_combined)}))
    return dict(sorted(yushang_rows.items()))


def _yushang_arr(yushang_max, *, yushang_restrict):
    return dict(type='array', items=yushang_restrict, minItems=1, maxItems=yushang_max, uniqueItems=True)


def _yushang_enum(yushang_values):
    return dict(type='string', enum=list(yushang_values))


def _yushang_catalog():
    yushang_group = _yushang_enum(_YUSHANG_TAGS)
    yushang_sector = _yushang_enum(yushang_key for yushang_key in _YUSHANG_TAGS if yushang_key.startswith('s.'))
    yushang_theme = _yushang_enum(yushang_key for yushang_key in _YUSHANG_TAGS if yushang_key.startswith('t.'))
    yushang_ref = dict(type='string', pattern='^N[0-9]{2}$')
    yushang_symbols = _yushang_enum((*YUSHANG_BOARD, *YUSHANG_MACROS))
    yushang_rows = (
        ('market_board', '固定跨市场指数、美元/离岸人民币和商品；美股个股仅限本期新闻里明确出现的受支持代码。返回时点快照或缺口。',
            {'codes': _yushang_arr(12, yushang_restrict=yushang_symbols)}, ()),
        ('market_close', '已归档盘后观察：指数、行业/ETF、成交额、涨停/炸板/跌停等；午报和早报只看前日。', {}, ()),
        ('market_breadth', '沪深上涨/下跌/平盘及口径；缺归档时午报才尝试带时点的公开午间宽度。', {}, ()),
        ('evidence_groups', '仅本期新闻的行业/主题关键词覆盖、新闻引用及代码候选；不是盘面热度或因果关系。',
            {'group': yushang_group}, ()),
        ('evidence_timeline', '按时序核对本期报道：可按主题/行业、新闻引用或已知股票过滤；不检索新闻库。',
            {'group': yushang_group, 'refs': _yushang_arr(6, yushang_restrict=yushang_ref), 'code': _YUSHANG_SYMBOL_ARG}, ()),
        ('get_sector_leaders', '仅从直接命中该行业关键词且明确列出证券代码的本期新闻找候选；不是行情龙头或市值排名。',
            {'sector': yushang_sector}, ('sector',)),
        ('get_theme_news', '只按主题过滤已提供的本期新闻；不访问外部新闻或历史事件库。',
            {'theme': yushang_theme}, ('theme',)),
        ('public_calendar', '截止之后的公开宏观日程预告（不含结果、预测值或私人日历）。', {}, ()),
        ('stock_check', '用本期明确证券代码核对报价、名称和时间；过时数据仅作已标明的参照。', {'code': _YUSHANG_SYMBOL_ARG}, ('code',)),
        ('stock_history', '六条以内已完成日线，只返回不复权数据；可按字段白名单压缩。',
            {'code': _YUSHANG_SYMBOL_ARG, 'fields': _yushang_arr(5, yushang_restrict=_yushang_enum(_YUSHANG_FIELDS['bars']))}, ('code',)),
        ('stock_company', '核对本期沪深证券的创立、上市日期等可锚定的身份资料；省略无历史有效记录的现行资料。',
            {'code': _YUSHANG_SYMBOL_ARG}, ('code',)),
        ('stock_financials', '本期沪深证券最新两期且公告及数据版本均早于截止日的财务字段；可选白名单字段。',
            {'code': _YUSHANG_SYMBOL_ARG, 'fields': _yushang_arr(7, yushang_restrict=_yushang_enum(_YUSHANG_FIELDS['financials']))}, ('code',)),
    )
    return {yushang_name: dict(name=yushang_name, description=yushang_desc,
             args=dict(type='object', properties=yushang_props, required=list(yushang_required), additionalProperties=False))
            for yushang_name, yushang_desc, yushang_props, yushang_required in yushang_rows}


_YUSHANG_TOOLS = _yushang_catalog()


def _yushang_close_archive(yushang_db_path, yushang_day, yushang_cutoff):
    from yushang_close import yushang_close_request
    return yushang_close_request(yushang_db_path, 'date=' + yushang_day.isoformat(), yushang_cutoff=yushang_cutoff)


def _yushang_financial_rows(yushang_sym, yushang_deadline):
    # Unlike the interactive endpoint, require provider version dates and never include TTM, segment or forward fields.
    yushang_columns = ('SECUCODE,REPORT_DATE,REPORT_TYPE,NOTICE_DATE,UPDATE_DATE,'
                      + ','.join(yushang_mkt._YUSHANG_PERIOD_FIELDS[yushang_key] for yushang_key in _YUSHANG_FIELDS['financials']))
    yushang_secu = yushang_mkt._yushang_secu(yushang_sym)
    yushang_req = yushang_mkt._yushang_url(yushang_mkt._YUSHANG_DC, dict(
        reportName='RPT_F10_FINANCE_MAINFINADATA', columns=yushang_columns, filter=f'(SECUCODE="{yushang_secu}")',
        pageNumber=1, pageSize=12, sortTypes=-1, sortColumns='REPORT_DATE', source='HSF10', client='PC'))
    yushang_payload = yushang_mkt._yushang_json(yushang_req, yushang_deadline)
    yushang_result = yushang_payload.get('result')
    yushang_raw = yushang_result.get('data') if isinstance(yushang_result, dict) else None
    if yushang_payload.get('success') is not True or not isinstance(yushang_raw, list) or len(yushang_raw) > 12:
        raise RuntimeError('无可核财务数据')
    return yushang_raw


def _yushang_nbs_preview(yushang_url, yushang_year, yushang_cutoff, yushang_deadline):
    yushang_bytes = yushang_cal.yushang_fetch(yushang_url, 3600, yushang_deadline)
    # The article's date (not its URL path) records publication; fail closed on missing/ambiguous metadata.
    yushang_meta = re.findall(rb'<meta\s+name=["\']PubDate["\']\s+content=["\']([0-9/ :]{16})["\']\s*/?>', yushang_bytes, re.I)
    if len(yushang_meta) != 1:
        return None
    yushang_at = datetime.strptime(yushang_meta[0].decode('ascii'), '%Y/%m/%d %H:%M').replace(tzinfo=_YUSHANG_CN)
    if yushang_at + _YUSHANG_MINUTE > yushang_cutoff:
        return None
    return yushang_cal.yushang_nbs_events(yushang_bytes, yushang_year, yushang_url)


def _yushang_global_preview(yushang_cutoff, yushang_deadline):
    # The desktop calendar calls a path which can load a private file. Never use that dispatcher.
    # The current-week export can be edited; only use a verified snapshot published by the cutoff.
    yushang_left = yushang_deadline - time.monotonic()
    if yushang_left <= 0:
        return []
    yushang_req = Request(yushang_cal.YUSHANG_FF, headers={'User-Agent': 'Antitone-Selfhosted/1.0 (financial-calendar)',
                                                         'Accept': 'application/json', 'Accept-Encoding': 'identity'})
    with yushang_cal.YUSHANG_OPENER.open(yushang_req, timeout=min(yushang_left, 2.5)) as yushang_resp:
        try:
            yushang_version = _yushang_time(parsedate_to_datetime(yushang_resp.headers.get('Last-Modified', '')))
        except (ValueError, TypeError, OverflowError):
            return []
        if yushang_resp.status != 200 or not yushang_version or yushang_version > yushang_cutoff:
            return []
        yushang_raw = bytearray()
        while len(yushang_raw) <= 65536 and time.monotonic() < yushang_deadline:
            yushang_new = yushang_resp.read1(min(8192, 65537 - len(yushang_raw)))
            if not yushang_new:
                if yushang_resp.length not in (None, 0):
                    return []
                return yushang_cal.yushang_ff(bytes(yushang_raw))[0]
            yushang_raw.extend(yushang_new)
    return []


class _YushangBriefTools:
    def __init__(self, yushang_db_path, yushang_kind, yushang_cutoff, yushang_news, yushang_stop):
        self.yushang_db_path = yushang_db_path
        self.yushang_kind = yushang_kind
        self.yushang_cutoff = yushang_cutoff
        self.yushang_stop = yushang_stop
        self.yushang_news = _yushang_news(yushang_news, min(yushang_cutoff, _yushang_now()))
        self.yushang_tickers = {yushang_sym for yushang_row in self.yushang_news.values() for yushang_sym in yushang_row['tickers']}
        self.yushang_us_equities = tuple(sorted({yushang_sym for yushang_row in self.yushang_news.values() for yushang_sym in yushang_row['us_tickers']}))
        self.yushang_end = time.monotonic() + _YUSHANG_BUDGET_SECONDS
        self.yushang_lock = Lock()
        self.yushang_requests = OrderedDict()
        self.yushang_cache_bytes = 0
        self.yushang_sources = {}
        self.yushang_facts = {}
        self.yushang_bytes = 0

    def catalog(self):
        yushang_catalog = deepcopy(_YUSHANG_TOOLS)
        yushang_catalog['market_board']['args']['properties']['codes']['items']['enum'] = list(self._yushang_board_codes())
        return list(yushang_catalog.values())

    def _yushang_board_codes(self):
        return tuple(yushang_key for yushang_key in (*YUSHANG_BOARD, *YUSHANG_MACROS)
                     if yushang_key not in YUSHANG_US_EQUITIES or yushang_key in self.yushang_us_equities)

    def _yushang_active(self):
        return not self.yushang_stop.is_set() and time.monotonic() < self.yushang_end

    def _yushang_deadline(self):
        return min(time.monotonic() + _YUSHANG_QUERY_TIME, self.yushang_end)

    def _yushang_load(self, yushang_key, yushang_func, yushang_deadline):
        if yushang_key not in self.yushang_sources and self._yushang_active() and time.monotonic() < yushang_deadline:
            try:
                yushang_data = yushang_func()
                self.yushang_sources[yushang_key] = yushang_data if self._yushang_active() and time.monotonic() < yushang_deadline else None
            except _YUSHANG_SKIP:
                self.yushang_sources[yushang_key] = None
        return self.yushang_sources.get(yushang_key)

    def _yushang_emit(self, yushang_key, yushang_label, yushang_source, yushang_at, yushang_body):
        if yushang_key in self.yushang_facts:
            return self.yushang_facts[yushang_key]
        yushang_fact = dict(id=f'M{len(self.yushang_facts) + 1:02}', label=yushang_label, source=yushang_source,
                            as_of=_yushang_iso(yushang_at), body=yushang_body)
        yushang_len = len(json.dumps(yushang_fact, ensure_ascii=False, allow_nan=False).encode('utf-8'))
        if yushang_len > _YUSHANG_MAX_REPLY - 2 or self.yushang_bytes + yushang_len > _YUSHANG_MAX_TOTAL:
            return None
        self.yushang_bytes += yushang_len
        self.yushang_facts[yushang_key] = yushang_fact
        return yushang_fact

    def _yushang_gap(self, yushang_key, yushang_label, yushang_reason):
        return self._yushang_emit(('gap', yushang_key), yushang_label, '覆盖检查', None,
                                  dict(status='unavailable', subject=yushang_label, note=yushang_reason))

    def _yushang_select(self, yushang_result):
        yushang_reply, yushang_total = [], 2
        for yushang_fact in yushang_result:
            if yushang_fact is None:
                continue
            yushang_len = len(json.dumps(yushang_fact, ensure_ascii=False, allow_nan=False).encode('utf-8')) + 2
            if yushang_total + yushang_len > _YUSHANG_MAX_REPLY:
                break
            yushang_reply.append(yushang_fact)
            yushang_total += yushang_len
        return yushang_reply

    def _yushang_args(self, yushang_name, yushang_args):
        yushang_schema = _YUSHANG_TOOLS[yushang_name]['args']
        yushang_props = yushang_schema['properties']
        if type(yushang_args) is not dict or yushang_args.keys() - yushang_props.keys() or set(yushang_schema['required']) - yushang_args.keys():
            raise ValueError('工具参数不在允许清单内')
        yushang_clean = {}
        for yushang_key, yushang_value in yushang_args.items():
            yushang_rule = yushang_props[yushang_key]
            if yushang_rule['type'] == 'array':
                if type(yushang_value) is not list or not 1 <= len(yushang_value) <= yushang_rule['maxItems']:
                    raise ValueError('工具列表参数超限')
                yushang_values, yushang_rule = yushang_value, yushang_rule['items']
            else:
                yushang_values = (yushang_value,)
            for yushang_entry in yushang_values:
                if (not isinstance(yushang_entry, str) or len(yushang_entry) > yushang_rule.get('maxLength', 24)
                        or 'enum' in yushang_rule and yushang_entry not in yushang_rule['enum']
                        or yushang_key == 'codes' and yushang_entry not in self._yushang_board_codes()
                        or yushang_key == 'refs' and yushang_entry not in self.yushang_news):
                    raise ValueError('工具参数没有可验证输入')
            if yushang_key == 'code':
                yushang_value = _yushang_sym(yushang_value)
                if yushang_value not in self.yushang_tickers:
                    raise ValueError('证券代码不在本期新闻证据中')
            if isinstance(yushang_value, list):
                yushang_value = tuple(sorted(set(yushang_value)))
            yushang_clean[yushang_key] = yushang_value
        return yushang_clean

    def _yushang_guard(self, yushang_key, yushang_action):
        if not self._yushang_active() or not self.yushang_lock.acquire(timeout=0.1):
            return []
        try:
            if not self._yushang_active():
                return []
            if yushang_key in self.yushang_requests:
                self.yushang_requests.move_to_end(yushang_key)
                yushang_result = self.yushang_requests[yushang_key][1]
            else:
                yushang_result = self._yushang_select(yushang_action())
                yushang_size = len(repr(yushang_key).encode('utf-8')) + len(json.dumps(
                    yushang_result, ensure_ascii=False, allow_nan=False).encode('utf-8'))
                if yushang_size <= _YUSHANG_CACHE_BYTES:
                    while self.yushang_cache_bytes + yushang_size > _YUSHANG_CACHE_BYTES:
                        self.yushang_cache_bytes -= self.yushang_requests.popitem(last=False)[1][0]
                    self.yushang_requests[yushang_key] = (yushang_size, yushang_result)
                    self.yushang_cache_bytes += yushang_size
            return deepcopy(yushang_result) if self._yushang_active() else []
        finally:
            self.yushang_lock.release()

    def initial(self):
        def yushang_build():
            yushang_deadline = self._yushang_deadline()
            yushang_close = [yushang_row for yushang_row in self._yushang_close(yushang_deadline,
                yushang_full=self.yushang_kind == 'postmarket') if yushang_row is not None]
            yushang_codes = (('sh000001', 'sz399001', 'sz399006', 'hkHSI') if self.yushang_kind == 'midday'
                else ('us.DJI', 'us.IXIC', 'us.INX', 'hkHSI', 'sh000001', 'sz399001', 'sz399006', *YUSHANG_MACROS) if self.yushang_kind == 'premarket'
                else ('sh000001', 'sz399001', 'sz399006', 'hkHSI', 'us.INX', *YUSHANG_MACROS))
            # Where a qualified close already exists, avoid putting the same market/period on the board twice.
            if self.yushang_kind != 'midday':
                yushang_covered = {yushang_row['body'].get('code') for yushang_row in yushang_close}
                yushang_codes = tuple(yushang_code for yushang_code in yushang_codes if yushang_code not in yushang_covered)
            yushang_board = [yushang_row for yushang_row in self._yushang_board(yushang_deadline, yushang_codes) if yushang_row is not None]
            if self.yushang_kind == 'midday':
                yushang_width = self._yushang_breadth(yushang_deadline)
                yushang_seen = {v['id'] for v in yushang_width if v}
                yushang_board.extend(v for v in yushang_width if v)
                yushang_close = [v for v in yushang_close if v['id'] not in yushang_seen]
            yushang_order = ((yushang_board + yushang_close) if self.yushang_kind in ('premarket', 'midday')
                             else (yushang_close + yushang_board))
            # Send actual quotes/structure ahead of gaps (and ahead of any later news-related tool calls).
            return sorted(yushang_order, key=lambda yushang_row: yushang_row['body'].get('status') in ('unavailable', 'partial', 'limited'))
        return self._yushang_guard(('initial',), yushang_build)

    def run(self, name, args):
        if not isinstance(name, str) or name not in _YUSHANG_TOOLS:
            raise ValueError('未知简报工具')
        yushang_args = self._yushang_args(name, args)
        if name == 'get_theme_news':
            name, yushang_args = 'evidence_timeline', {'group': yushang_args['theme']}
        if name == 'market_board':
            yushang_args.setdefault('codes', tuple(sorted(yushang_code for yushang_code in self._yushang_board_codes() if yushang_code not in YUSHANG_US_EQUITIES)))
        if name in ('stock_history', 'stock_financials'):
            yushang_fields = _YUSHANG_FIELDS['bars' if name == 'stock_history' else 'financials']
            yushang_args.setdefault('fields', tuple(sorted(yushang_fields)))
        # A projection can change which optional fields are shown, not which facts are created.
        yushang_key = (name, *sorted(yushang_args.items()))
        return self._yushang_guard(yushang_key, lambda: self._yushang_dispatch(name, yushang_args))

    def _yushang_dispatch(self, yushang_name, yushang_args):
        yushang_deadline = self._yushang_deadline()
        if yushang_name == 'market_board':
            return self._yushang_board(yushang_deadline, yushang_args.get('codes', tuple(YUSHANG_BOARD)[:8] + tuple(YUSHANG_MACROS)))
        if yushang_name == 'market_close':
            return self._yushang_close(yushang_deadline)
        if yushang_name == 'market_breadth':
            return self._yushang_breadth(yushang_deadline)
        if yushang_name == 'evidence_groups':
            return self._yushang_groups(yushang_args.get('group'))
        if yushang_name == 'evidence_timeline':
            return self._yushang_timeline(yushang_args)
        if yushang_name == 'get_sector_leaders':
            return self._yushang_leaders(yushang_args['sector'])
        if yushang_name == 'public_calendar':
            return self._yushang_calendar(yushang_deadline)
        return self._yushang_stock(yushang_name, yushang_args, yushang_deadline)

    def _yushang_board(self, yushang_deadline, yushang_codes):
        yushang_set = set(yushang_codes)
        yushang_rows = {}
        yushang_out = []
        for yushang_key, yushang_set_group, yushang_loader, yushang_provider in (
            ('board', YUSHANG_BOARD, yushang_global_board, '腾讯行情'), ('macro', YUSHANG_MACROS, yushang_global_macro, '新浪财经行情')):
            if not yushang_set & yushang_set_group.keys():
                continue
            def yushang_fetch_market():
                yushang_limit = min(yushang_deadline, time.monotonic() + 3.5)
                if yushang_key == 'board':
                    return yushang_loader(self.yushang_cutoff, _yushang_now(), self.yushang_kind, yushang_limit,
                                          yushang_us_equities=self.yushang_us_equities)
                return yushang_loader(self.yushang_cutoff, _yushang_now(), yushang_limit)
            yushang_rows = self._yushang_load(yushang_key, yushang_fetch_market, yushang_deadline) or {}
            for yushang_code, (yushang_label, _) in yushang_set_group.items():
                if yushang_code not in yushang_set:
                    continue
                yushang_item = yushang_rows.get(yushang_code)
                yushang_at = _yushang_time(yushang_item[0]) if isinstance(yushang_item, tuple) and len(yushang_item) == 2 else None
                if not yushang_at or yushang_at > min(self.yushang_cutoff, _yushang_now()):
                    yushang_out.append(self._yushang_gap(('board', yushang_code), yushang_label,
                        '无截止时点内且时间口径可核的来源快照；不代表零涨跌或休市。'))
                else:
                    yushang_body = yushang_item[1]
                    if yushang_code in self.yushang_us_equities:
                        yushang_body = dict(yushang_body, evidence_refs=[yushang_row['ref'] for yushang_row in self.yushang_news.values()
                                            if yushang_code in yushang_row['us_tickers']][:8])
                    yushang_out.append(self._yushang_emit(('board', yushang_code), yushang_label, yushang_provider, yushang_at, yushang_body))
        return yushang_out

    def _yushang_archive(self, yushang_deadline):
        yushang_now = min(self.yushang_cutoff, _yushang_now()).astimezone(_YUSHANG_CN)
        yushang_day = yushang_now.date()
        yushang_is_post = self.yushang_kind == 'postmarket'
        if yushang_is_post and (yushang_now.time() < yushang_clock(15) or yushang_day.weekday() >= 5):
            return None
        for yushang_offset in ((0,) if yushang_is_post else range(1, 8)):
            yushang_on = yushang_day - timedelta(days=yushang_offset)
            if yushang_on.weekday() >= 5:
                continue
            yushang_row = self._yushang_load(('close', yushang_on), lambda: _yushang_close_archive(
                self.yushang_db_path, yushang_on, self.yushang_cutoff), yushang_deadline)
            if (not isinstance(yushang_row, dict) or yushang_row.get('status') not in ('ready', 'partial')
                    or yushang_row.get('basis') != 'post_close' or _yushang_day(yushang_row.get('trade_date')) != yushang_on):
                continue
            yushang_collected = _yushang_time(yushang_row.get('collected_at'))
            if (yushang_collected and yushang_collected <= yushang_now and yushang_collected.astimezone(_YUSHANG_CN).date() == yushang_on
                    and yushang_collected.astimezone(_YUSHANG_CN).time() >= yushang_clock(15)):
                return yushang_row
        return None

    def _yushang_archive_time(self, yushang_row, yushang_archive):
        yushang_at = _yushang_time(yushang_row.get('as_of'))
        yushang_observed = _yushang_time(yushang_archive.get('collected_at'))
        if (yushang_at and yushang_observed and yushang_at <= yushang_observed
                and yushang_at.astimezone(_YUSHANG_CN).date().isoformat() == yushang_archive['trade_date']):
            return yushang_at
        return None

    def _yushang_scope(self, yushang_archive):
        return dict(trade_date=yushang_archive['trade_date'], basis='post_close',
                    session_basis='当日盘后归档观察（非交易所终值）' if self.yushang_kind == 'postmarket'
                    else '近期最近可用的前序交易日盘后归档（非今日盘面）')

    def _yushang_width(self, yushang_data, yushang_at, yushang_scope):
        yushang_counts = {yushang_key: yushang_data.get(yushang_key) for yushang_key in ('adv', 'dec', 'flat', 'total')}
        if (not yushang_at or any(type(yushang_n) is not int or not 0 <= yushang_n <= 30000 for yushang_n in yushang_counts.values())
                or not yushang_counts['total'] or sum(yushang_counts[yushang_key] for yushang_key in ('adv', 'dec', 'flat')) != yushang_counts['total']):
            return None
        yushang_source = _yushang_text(yushang_data.get('source'))
        yushang_range = _yushang_text(yushang_data.get('scope'))
        if not yushang_source or not yushang_range:
            return None
        return self._yushang_emit(('breadth', yushang_scope['basis']), '市场宽度', yushang_source, yushang_at,
            {**yushang_scope, **yushang_counts, 'scope': yushang_range})

    def _yushang_breadth(self, yushang_deadline):
        if self.yushang_kind == 'midday':
            yushang_raw = self._yushang_load('live-breadth', lambda: yushang_mkt._yushang_breadth(yushang_deadline), yushang_deadline)
            if isinstance(yushang_raw, dict):
                yushang_at = _yushang_time(yushang_raw.get('as_of'))
                yushang_cn = yushang_at.astimezone(_YUSHANG_CN) if yushang_at else None
                if (yushang_cn and yushang_cn <= min(self.yushang_cutoff, _yushang_now())
                        and yushang_cn.date() == self.yushang_cutoff.astimezone(_YUSHANG_CN).date()
                        and yushang_cn.weekday() < 5 and yushang_clock(11, 25) <= yushang_cn.time() <= yushang_clock(12, 59, 59)):
                    yushang_fact = self._yushang_width(yushang_raw, yushang_at,
                        dict(trade_date=yushang_cn.date().isoformat(), basis='午间时点；沪深范围不含无来源确认市场'))
                    if yushang_fact:
                        return [yushang_fact]
        yushang_archive = self._yushang_archive(yushang_deadline)
        yushang_width = yushang_archive.get('breadth') if yushang_archive else None
        yushang_fact = (self._yushang_width(yushang_width, self._yushang_archive_time(yushang_width, yushang_archive),
                                         self._yushang_scope(yushang_archive)) if isinstance(yushang_width, dict) else None)
        return [yushang_fact or self._yushang_gap('width', '市场宽度', '无对应日期与统计口径一致的已核验宽度；不代表零上涨或零下跌。')]

    def _yushang_close(self, yushang_deadline, yushang_full=True):
        yushang_archive = self._yushang_archive(yushang_deadline)
        if not yushang_archive:
            return [self._yushang_gap('close', '盘后归档', '截止时点没有合格归档；不使用当期截止之后的补采或其他盘面代替。')]
        yushang_scope = self._yushang_scope(yushang_archive)
        yushang_out = []
        yushang_breadth = yushang_archive.get('breadth')
        if isinstance(yushang_breadth, dict):
            yushang_out.append(self._yushang_width(yushang_breadth,
                self._yushang_archive_time(yushang_breadth, yushang_archive), yushang_scope))
        for yushang_row in yushang_archive.get('indices', [])[:5]:
            yushang_at = self._yushang_archive_time(yushang_row, yushang_archive)
            yushang_code = _yushang_text(yushang_row.get('code'), 20)
            yushang_name = _yushang_text(yushang_row.get('name'))
            yushang_source = _yushang_text(yushang_row.get('source'))
            yushang_price, yushang_pct = (_yushang_num(yushang_row.get('price'), 0.001), _yushang_num(yushang_row.get('pct'), -100, 100))
            if yushang_at and yushang_code and yushang_name and yushang_source and yushang_price is not None and yushang_pct is not None:
                yushang_out.append(self._yushang_emit(('close-index', yushang_code), yushang_name, yushang_source, yushang_at,
                    dict(**yushang_scope, code=yushang_code, name=yushang_name, market='A股', price=yushang_price, pct=yushang_pct)))
        yushang_amount = _yushang_num(yushang_archive.get('amount'), 0)
        yushang_amount_source = _yushang_text(yushang_archive.get('amount_source'))
        yushang_amount_scope = _yushang_text(yushang_archive.get('amount_scope'))
        if yushang_amount is not None and yushang_amount_source and yushang_amount_scope:
            yushang_out.append(self._yushang_emit('close-amount', '盘后成交额', yushang_amount_source, None,
                dict(**yushang_scope, amount_scope=yushang_amount_scope, amount=yushang_amount, unit='元')))
        yushang_issues = [yushang_note for yushang_v in yushang_archive.get('issues', [])[:8] if (yushang_note := _yushang_text(yushang_v, 100))]
        if yushang_issues:
            yushang_out.append(self._yushang_emit('close-issues', '盘后归档覆盖缺口', '归档覆盖检查', None,
                dict(**yushang_scope, status='partial', issues=yushang_issues)))
        if yushang_full or self.yushang_kind == 'postmarket':
            yushang_valid_pools = set()
            for yushang_pool, yushang_label in (('zt', '盘后涨停'), ('zb', '盘后炸板'), ('dt', '盘后跌停')):
                yushang_data = yushang_archive.get(yushang_pool)
                if not isinstance(yushang_data, dict):
                    continue
                yushang_n, yushang_src, yushang_range = yushang_data.get('total'), _yushang_text(yushang_data.get('source')), _yushang_text(yushang_data.get('scope'))
                yushang_at = self._yushang_archive_time(yushang_data, yushang_archive)
                if type(yushang_n) is not int or not 0 <= yushang_n <= 30000 or not yushang_src or not yushang_range or (not yushang_at and yushang_data.get('as_of') is not None):
                    continue
                yushang_pool_row = dict(scope=yushang_range, total=yushang_n, as_of=_yushang_iso(yushang_at))
                if yushang_pool == 'zt' and yushang_data.get('leaders'):
                    yushang_streaks = [v.get('lbc') for v in yushang_data['leaders'] if isinstance(v, dict)]
                    if (yushang_streaks and all(type(v) is int and 1 <= v <= 100 for v in yushang_streaks)
                            and len(set(yushang_streaks)) == 1 and len(yushang_streaks) <= yushang_n):
                        yushang_pool_row['high_streak'] = yushang_streaks[0]
                if yushang_pool == 'zt':
                    yushang_leaders = []
                    for yushang_leader in yushang_data.get('leaders', [])[:12]:
                        yushang_symbol = _yushang_sym(yushang_leader.get('code'))
                        yushang_name = _yushang_text(yushang_leader.get('name'))
                        yushang_streak = yushang_leader.get('lbc')
                        if yushang_symbol in self.yushang_tickers and yushang_name and type(yushang_streak) is int and 1 <= yushang_streak <= 100:
                            yushang_leaders.append(dict(code=yushang_symbol, name=yushang_name, lbc=yushang_streak))
                    yushang_pool_row['leaders'] = yushang_leaders[:6]
                yushang_valid_pools.add(yushang_pool)
                yushang_out.append(self._yushang_emit(('close-pool', yushang_pool), yushang_label, yushang_src, yushang_at,
                    {**yushang_scope, yushang_pool: yushang_pool_row}))
            yushang_rate = _yushang_num(yushang_archive.get('zb_rate'), 0, 100)
            if yushang_rate is not None and {'zt', 'zb'} <= yushang_valid_pools:
                yushang_out.append(self._yushang_emit('close-pool-rate', '盘后炸板率', '同批次盘后归档', None,
                    dict(**yushang_scope, zb_rate=yushang_rate, definition='炸板÷（涨停＋炸板）×100')))
        yushang_basis = yushang_archive.get('sector_basis')
        if yushang_full and yushang_basis in ('industry', 'etf'):
            yushang_sectors = []
            for yushang_row in yushang_archive.get('sectors', [])[:100]:
                yushang_at = self._yushang_archive_time(yushang_row, yushang_archive)
                yushang_name, yushang_code, yushang_source = (_yushang_text(yushang_row.get('name')), _yushang_text(yushang_row.get('code'), 24), _yushang_text(yushang_row.get('source')))
                yushang_pct = _yushang_num(yushang_row.get('pct'), -100, 100)
                yushang_proxy = _yushang_text(yushang_row.get('proxy'), 16) or None
                if yushang_at and yushang_name and yushang_code and yushang_source and yushang_pct is not None and (yushang_basis != 'etf' or yushang_proxy):
                    yushang_sectors.append(dict(name=yushang_name, code=yushang_code, source=yushang_source, pct=yushang_pct,
                        as_of=_yushang_iso(yushang_at), proxy=yushang_proxy))
            yushang_sorted = sorted(yushang_sectors, key=lambda yushang_item: (yushang_item['pct'], yushang_item['code']))
            if yushang_sorted:
                yushang_rows = yushang_sorted if len(yushang_sorted) <= 6 else yushang_sorted[:3] + yushang_sorted[-3:]
                yushang_out.append(self._yushang_emit('close-sector', '盘后行业样本' if yushang_basis == 'industry' else '盘后行业 ETF 代理样本',
                    '盘后行情归档（逐项标明来源）', None, dict(**yushang_scope, sector_basis=yushang_basis,
                    note='仅在已归档样本内选取涨跌幅两端，不代表全部市场行业。', sectors=yushang_rows)))
        return yushang_out or [self._yushang_gap('close', '盘后归档', '归档没有可核的截止时点行情字段。')]

    def _yushang_group_rows(self, yushang_label):
        return [yushang_row for yushang_row in self.yushang_news.values() if yushang_label in yushang_row['tags']]

    def _yushang_groups(self, yushang_selected):
        yushang_rows = [(yushang_tag, self._yushang_group_rows(yushang_tag)) for yushang_tag in
                        ((yushang_selected,) if yushang_selected else _YUSHANG_TAGS)]
        yushang_out = []
        for yushang_tag, yushang_matches in sorted(yushang_rows, key=lambda yushang_pair: (-len(yushang_pair[1]), yushang_pair[0]))[:8]:
            if yushang_matches:
                yushang_out.append(self._yushang_emit(('groups', yushang_tag), _YUSHANG_TAGS[yushang_tag][0] + '报道覆盖', '本期输入新闻', None,
                    dict(group=yushang_tag, count=len(yushang_matches), refs=[yushang_row['ref'] for yushang_row in yushang_matches[:12]],
                         basis='本期新闻关键词命中；不是全市场热度或盘面涨跌')))
        return yushang_out or [self._yushang_gap(('groups', yushang_selected), '本期报道覆盖', '本期输入中没有可核的对应行业或主题关键词命中。')]

    def _yushang_timeline(self, yushang_args):
        yushang_rows = list(self.yushang_news.values())
        if 'group' in yushang_args:
            yushang_rows = self._yushang_group_rows(yushang_args['group'])
        if 'refs' in yushang_args:
            yushang_rows = [yushang_row for yushang_row in yushang_rows if yushang_row['ref'] in yushang_args['refs']]
        if 'code' in yushang_args:
            yushang_rows = [yushang_row for yushang_row in yushang_rows if yushang_args['code'] in yushang_row['tickers']]
        yushang_out = []
        for yushang_row in sorted(yushang_rows, key=lambda yushang_r: (yushang_r['published_at'], yushang_r['ref']))[-6:]:
            yushang_ref = yushang_row['ref']
            yushang_out.append(self._yushang_emit(('news', yushang_ref), f'{yushang_ref} 报道线索', yushang_row['source'],
                _yushang_time(yushang_row['published_at']), dict(ref=yushang_ref, title=yushang_row['title'], excerpt=yushang_row['excerpt'],
                tickers=yushang_row['tickers'] + yushang_row['us_tickers'], groups=yushang_row['tags'], basis='报道原文线索，时序和同现不证明事件或传导因果')))
        return yushang_out

    def _yushang_leaders(self, yushang_sector):
        yushang_candidates = {}
        for yushang_row in self._yushang_group_rows(yushang_sector):
            # A firm must actually occur in the same text clause as the sector term. Co-occurrence is still only a candidate.
            yushang_clauses = re.split(r'[。；！？;!?]', yushang_row['title']) + re.split(r'[。；！？;!?]', yushang_row['excerpt'])
            for yushang_clause in yushang_clauses:
                if not _YUSHANG_TAG_RX[yushang_sector].search(yushang_clause):
                    continue
                for yushang_match in _YUSHANG_TICKERS.finditer(yushang_clause):
                    yushang_sym = _yushang_sym(yushang_match[1] or yushang_match[0])
                    if yushang_sym and yushang_sym in yushang_row['tickers']:
                        yushang_candidates.setdefault(yushang_sym, set()).add(yushang_row['ref'])
        if not yushang_candidates:
            return [self._yushang_gap(('leaders', yushang_sector), '行业个股样本缺口', '本期新闻没有同一文本片段共同出现的行业词与明确代码，不自动补行业名单。')]
        return [self._yushang_emit(('leaders', yushang_sector), _YUSHANG_TAGS[yushang_sector][0] + '新闻个股候选', '本期输入新闻', None,
            dict(sector=yushang_sector, basis='本期同片段关键词与证券代码共同出现；不是已证实的行业归属、传导或龙头排名',
                 candidates=[dict(code=yushang_code, refs=sorted(yushang_refs)[:5])
                             for yushang_code, yushang_refs in sorted(yushang_candidates.items())[:6]]))]

    def _yushang_calendar(self, yushang_deadline):
        yushang_start = self.yushang_cutoff.astimezone(_YUSHANG_CN)
        yushang_end = datetime.combine(yushang_start.date() + timedelta(days=3), yushang_clock(), _YUSHANG_CN)
        yushang_rows = []
        yushang_index = self._yushang_load('nbs-index', lambda: yushang_cal.yushang_nbs_urls(yushang_cal.yushang_fetch(
            yushang_cal.YUSHANG_NBS, 3600, min(yushang_deadline, time.monotonic() + 2.0))), yushang_deadline) or {}
        yushang_covered = set()
        for yushang_year in sorted({yushang_start.year, (yushang_end - timedelta(seconds=1)).year}):
            yushang_url = yushang_index.get(yushang_year)
            if not yushang_url:
                continue
            yushang_pub = re.search(r'/([0-9]{6})/t([0-9]{8})_', urlsplit(yushang_url).path)
            yushang_stamp = yushang_pub[2] if yushang_pub and yushang_pub[1] == yushang_pub[2][:6] else ''
            yushang_pub_day = _yushang_day(f'{yushang_stamp[:4]}-{yushang_stamp[4:6]}-{yushang_stamp[6:]}')
            # Date-only publication is usable only on a later Beijing day.
            if not yushang_pub_day or not yushang_pub_day < yushang_start.date():
                continue
            # No archived version is available for the NBS page. Never fetch it for retrospective briefs.
            if not timedelta(0) <= _yushang_now() - self.yushang_cutoff <= timedelta(minutes=5):
                continue
            yushang_nbs = self._yushang_load(('nbs', yushang_year), lambda: _yushang_nbs_preview(
                yushang_url, yushang_year, self.yushang_cutoff, min(yushang_deadline, time.monotonic() + 2.0)), yushang_deadline)
            if yushang_nbs:
                yushang_schedule, yushang_bad = yushang_nbs
                if not yushang_bad:
                    yushang_covered.add(yushang_year)
                yushang_rows.extend(yushang_schedule)
        yushang_global = self._yushang_load('global-calendar', lambda: _yushang_global_preview(
            self.yushang_cutoff, yushang_deadline), yushang_deadline) or []
        yushang_rows.extend(yushang_global)
        yushang_out = []
        yushang_candidates = []
        for yushang_row in yushang_rows:
            yushang_at = _yushang_time(yushang_row.get('scheduled_at'))
            yushang_importance = yushang_row.get('importance')
            if (not yushang_at or not self.yushang_cutoff < yushang_at < yushang_end
                    or yushang_row.get('status') != 'scheduled' or type(yushang_importance) is not int or yushang_importance < 3):
                continue
            yushang_label = _yushang_text(yushang_row.get('title'), 95)
            yushang_source = _yushang_text(yushang_row.get('source_name'))
            if yushang_label and yushang_source:
                yushang_candidates.append((yushang_at, yushang_label, yushang_source, _yushang_text(yushang_row.get('currency'), 3)))
        for yushang_at, yushang_label, yushang_source, yushang_currency in sorted(set(yushang_candidates))[:6]:
            yushang_out.append(self._yushang_emit(('calendar', yushang_at, yushang_label, yushang_source), yushang_label,
                 yushang_source, None, dict(basis='预告，日程可能调整；不表示事件已发生', status='scheduled',
                                           scheduled_at=_yushang_iso(yushang_at), currency=yushang_currency or None)))
        yushang_note = '仅含公开统计年表及能核对更新时间的当周宏观预告；无记录不代表无事件。'
        if not yushang_global:
            yushang_note += ' 海外周表缺可用截止版本。'
        if len(yushang_covered) != len({yushang_start.year, (yushang_end - timedelta(seconds=1)).year}):
            yushang_note += ' 中国统计年表未完整覆盖。'
        return yushang_out + [self._yushang_emit('calendar-scope', '日历预告覆盖', '公开日历覆盖检查', None,
            dict(status='limited', basis='预告，不含实际值或预测值', until_exclusive=_yushang_iso(yushang_end), note=yushang_note))]

    def _yushang_stock(self, yushang_tool, yushang_args, yushang_deadline):
        yushang_sym = yushang_args['code']
        yushang_published = [yushang_row['ref'] for yushang_row in self.yushang_news.values()
                             if yushang_sym in yushang_row['tickers']][:8]
        yushang_link = dict(code=yushang_sym, evidence_refs=yushang_published)
        yushang_known = min(self.yushang_cutoff, _yushang_now())
        yushang_local = yushang_known.astimezone(_YUSHANG_CN)
        yushang_label = dict(stock_check='个股时点报价', stock_history='个股历史日线', stock_company='公司身份资料', stock_financials='财报历史版本')[yushang_tool]
        if yushang_tool == 'stock_check':
            yushang_up = self._yushang_load(('quote', yushang_sym), lambda: yushang_mkt._yushang_quotes((yushang_sym,), yushang_deadline), yushang_deadline) or {}
            yushang_row = yushang_up.get(yushang_sym, {})
            yushang_at = _yushang_time(yushang_row.get('quote_time'))
            yushang_cn = yushang_at.astimezone(_YUSHANG_CN) if yushang_at else None
            yushang_price = _yushang_num(yushang_row.get('price'), 0.001, 10**8)
            yushang_latest = yushang_cn and yushang_cn.date() == yushang_local.date()
            if (yushang_price is not None and yushang_at and timedelta() <= yushang_known - yushang_at <= timedelta(days=5)
                    and yushang_cn.weekday() < 5 and yushang_clock(9, 30) <= yushang_cn.time() <= yushang_clock(18)
                    and (not yushang_latest and yushang_cn.time() >= yushang_clock(15) or yushang_latest and self.yushang_kind != 'premarket')):
                yushang_px_old = _yushang_num(yushang_row.get('prev_close'), 0.001, 10**8)
                yushang_pct = round((yushang_price / yushang_px_old - 1) * 100, 3) if yushang_px_old else None
                yushang_name = _yushang_text(yushang_row.get('name'))
                if yushang_name:
                    return [self._yushang_emit((yushang_tool, yushang_sym), yushang_label, '腾讯行情', yushang_at,
                        dict(**yushang_link, name=yushang_name, price=yushang_price, currency='CNY', pct=yushang_pct,
                             unit='元', basis='当期时点快照，不是实时行情或交易所收盘' if yushang_latest else '前序交易日盘后快照，不是今日行情'))]
        elif yushang_tool == 'stock_history':
            yushang_fields = yushang_args.get('fields', _YUSHANG_FIELDS['bars'])
            yushang_rows = self._yushang_load(('history', yushang_sym), lambda: self._yushang_bars(
                yushang_sym, yushang_local.date(), yushang_deadline), yushang_deadline) or []
            return self._yushang_project(yushang_rows, yushang_tool, yushang_sym, yushang_label, '腾讯不复权日线', yushang_link, yushang_fields)
        elif yushang_tool == 'stock_company':
            yushang_row = self._yushang_load(('company', yushang_sym), lambda: yushang_mkt._yushang_profile(yushang_sym, yushang_deadline), yushang_deadline) or {}
            yushang_founded = _yushang_day(yushang_row.get('founded_date'))
            yushang_listing = _yushang_day(yushang_row.get('listing_date'))
            if (yushang_row.get('secucode') == yushang_mkt._yushang_secu(yushang_sym) and yushang_founded and yushang_listing
                    and yushang_founded <= yushang_listing < yushang_local.date()):
                return [self._yushang_emit((yushang_tool, yushang_sym), yushang_label, '东方财富 F10', None,
                    dict(**yushang_link, exchange=yushang_sym[:2].upper(), founded_date=yushang_founded.isoformat(),
                         listing_date=yushang_listing.isoformat(), basis='仅使用已发生的公司身份日期；现行主营、行业、名称不作历史事实'))]
        else:
            yushang_fields = yushang_args.get('fields', _YUSHANG_FIELDS['financials'])
            yushang_raw = self._yushang_load(('financials', yushang_sym), lambda: _yushang_financial_rows(yushang_sym, yushang_deadline), yushang_deadline) or []
            yushang_rows = self._yushang_financials(yushang_raw, yushang_sym, yushang_local.date())
            return self._yushang_project(yushang_rows, yushang_tool, yushang_sym, yushang_label, '东方财富 F10 主要财务数据', yushang_link, yushang_fields)
        return [self._yushang_gap((yushang_tool, yushang_sym), yushang_label, '无可核对且截止时点内的个股资料；不以采集时间补行情时间。')]

    def _yushang_project(self, yushang_rows, yushang_tool, yushang_sym, yushang_label, yushang_source, yushang_link, yushang_fields):
        yushang_out = []
        for yushang_day, yushang_basis, yushang_row in yushang_rows:
            yushang_values = {yushang_key: yushang_row[yushang_key] for yushang_key in yushang_fields if yushang_row.get(yushang_key) is not None}
            if not yushang_values:
                continue
            # Each shape is a projection of one fact identity, never a fresh ID or provider request.
            yushang_meta = {yushang_key: yushang_val for yushang_key, yushang_val in yushang_row.items()
                            if yushang_key not in _YUSHANG_FIELDS['bars' if yushang_tool == 'stock_history' else 'financials']}
            yushang_fact = self._yushang_emit((yushang_tool, yushang_sym, yushang_day), yushang_label, yushang_source, None,
                dict(**yushang_link, **yushang_row, basis=yushang_basis))
            if yushang_fact:
                yushang_out.append({**yushang_fact, 'body': dict(**yushang_link, **yushang_meta, **yushang_values, basis=yushang_basis)})
        return yushang_out or [self._yushang_gap((yushang_tool, yushang_sym), yushang_label,
            '截止前没有符合日期、版本与字段核验条件的数据。')]

    def _yushang_bars(self, yushang_sym, yushang_before, yushang_deadline):
        yushang_from = (yushang_before - timedelta(days=20)).isoformat()
        yushang_end = (yushang_before - timedelta(days=1)).isoformat()
        yushang_url = yushang_mkt._yushang_url(yushang_mkt._YUSHANG_DAY, {'param': f'{yushang_sym},day,{yushang_from},{yushang_end},12,'})
        yushang_payload = yushang_mkt._yushang_json(yushang_url, yushang_deadline)
        yushang_parent = yushang_payload.get('data')
        yushang_node = yushang_parent.get(yushang_sym) if isinstance(yushang_parent, dict) else None
        yushang_raw = yushang_node.get('day') if isinstance(yushang_node, dict) else None
        if yushang_payload.get('code') != 0 or not isinstance(yushang_raw, list) or len(yushang_raw) > 24:
            return []
        yushang_records, yushang_conflicts = {}, set()
        for yushang_values in yushang_raw:
            if not isinstance(yushang_values, list) or len(yushang_values) < 6:
                continue
            yushang_day = _yushang_day(yushang_values[0])
            if (not yushang_day or yushang_day.weekday() >= 5 or not yushang_from <= yushang_day.isoformat() <= yushang_end):
                continue
            yushang_open, yushang_close, yushang_high, yushang_low = [yushang_mkt._yushang_number(yushang_value) for yushang_value in yushang_values[1:5]]
            if (None in (yushang_open, yushang_close, yushang_high, yushang_low)
                    or not 0 < yushang_low <= min(yushang_open, yushang_close) <= max(yushang_open, yushang_close) <= yushang_high <= 10**8):
                continue
            yushang_record = dict(trade_date=yushang_day.isoformat(), open=yushang_open, close=yushang_close,
                high=yushang_high, low=yushang_low, volume=yushang_mkt._yushang_volume(yushang_values[5]), currency='CNY', volume_unit='股')
            if yushang_day in yushang_records and yushang_record != yushang_records[yushang_day]:
                yushang_conflicts.add(yushang_day)
            yushang_records[yushang_day] = yushang_record
        return [(yushang_day, '截止日前已完成的不复权交易日；仅有日期粒度', yushang_records[yushang_day])
                for yushang_day in sorted(yushang_records.keys() - yushang_conflicts)[-6:]]

    def _yushang_financials(self, yushang_rows, yushang_sym, yushang_before):
        yushang_outputs = {}
        yushang_blocked = set()
        for yushang_row in yushang_rows:
            if not isinstance(yushang_row, dict) or yushang_row.get('SECUCODE') != yushang_mkt._yushang_secu(yushang_sym):
                continue
            yushang_end, yushang_notice, yushang_update = (_yushang_finance_day(yushang_row.get(yushang_key))
                           for yushang_key in ('REPORT_DATE', 'NOTICE_DATE', 'UPDATE_DATE'))
            yushang_type = yushang_row.get('REPORT_TYPE')
            if not yushang_end or not isinstance(yushang_type, str) or yushang_mkt._YUSHANG_PERIOD_ENDS.get(yushang_type) != yushang_end.isoformat()[5:]:
                continue
            if not yushang_notice or not yushang_update or not yushang_end <= yushang_notice <= yushang_update < yushang_before:
                yushang_blocked.add(yushang_end)
                continue
            yushang_data = {yushang_key: yushang_value for yushang_key in _YUSHANG_FIELDS['financials']
                if (yushang_value := _yushang_num(yushang_mkt._yushang_number(yushang_row.get(yushang_mkt._YUSHANG_PERIOD_FIELDS[yushang_key])))) is not None}
            if yushang_data:
                yushang_old = yushang_outputs.get(yushang_end)
                yushang_version = dict(**yushang_data, period_end=yushang_end.isoformat(), notice_date=yushang_notice.isoformat(),
                               version_date=yushang_update.isoformat(), report_type=yushang_type, unit='营收、净利为元；同比、毛利率、ROE为百分数；EPS为元/股')
                if yushang_old and yushang_old[0] == yushang_update and yushang_old[1] != yushang_version:
                    yushang_blocked.add(yushang_end)
                if not yushang_old or yushang_old[0] < yushang_update:
                    yushang_outputs[yushang_end] = (yushang_update, yushang_version)
        return [(yushang_day, '公告日和来源版本日期均早于本期截止日', yushang_outputs[yushang_day][1])
                for yushang_day in sorted(yushang_outputs.keys() - yushang_blocked, reverse=True)[:2]]


def _yushang_finance_day(yushang_raw):
    if isinstance(yushang_raw, str) and re.fullmatch(r'20[0-9]{2}-[0-9]{2}-[0-9]{2}(?: 00:00:00)?', yushang_raw):
        return _yushang_day(yushang_raw[:10])
    return None


def yushang_brief_tools(db_path, kind, cutoff, news, stop_event):
    if kind not in ('premarket', 'midday', 'postmarket') or not isinstance(cutoff, datetime) or cutoff.utcoffset() is None or not isinstance(news, list):
        raise ValueError('简报事实工具需要有效期别、带时区截止时刻与新闻证据列表')
    return _YushangBriefTools(db_path, kind, cutoff, news, stop_event)

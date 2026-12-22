"""Public financial calendar adapter for the local Antitone collector (Python 3.10+)."""
from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import threading
import time
from collections import OrderedDict
from datetime import date, datetime, time as yushang_clock, timedelta, timezone
from html.parser import HTMLParser
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

YUSHANG_CN = timezone(timedelta(hours=8))
YUSHANG_SSE = 'https://www.sse.com.cn/disclosure/dealinstruc/closed/'
YUSHANG_NBS = 'https://www.stats.gov.cn/xxgk/sjfb/fbrcb/'
YUSHANG_EM = 'https://datacenter-web.eastmoney.com/securities/api/data/v1/get'
YUSHANG_FF = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json'
YUSHANG_FF_PAGE = 'https://www.forexfactory.com/calendar'
YUSHANG_REPORTS = {
    'earnings': ('RPT_PUBLIC_BS_APPOIN', 'APPOINT_PUBLISH_DATE', 'https://data.eastmoney.com/bbsj/', 'event.earnings', '财报披露'),
    'unlock': ('RPT_LIFT_STAGE', 'FREE_DATE', 'https://data.eastmoney.com/dxf/q/', 'event.unlock', '限售股解禁'),
    'equity': ('RPT_IPO_CALENDAR', 'TRADE_DATE', 'https://data.eastmoney.com/xg/xg/calendar.html', 'event.ipo', '新股发行'),
}
YUSHANG_MARKETS = {'cn', 'hk', 'us', 'global'}
YUSHANG_STATES = {'scheduled', 'released', 'canceled'}
YUSHANG_HOLIDAY_NAMES = ('元旦', '春节', '清明节', '劳动节', '端午节', '中秋节', '国庆节')
YUSHANG_FIELDS = {'from_at', 'to_at', 'limit', 'market', 'event_type', 'calendar_category', 'asset_class',
                 'status', 'country', 'importance', 'symbol', 'sector', 'sort'}
YUSHANG_DATE = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}\Z')
YUSHANG_TIME = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,6})?)?')
YUSHANG_TOKEN = re.compile(r'[a-zA-Z][a-zA-Z0-9_.-]*\Z')
YUSHANG_CODE = re.compile(r'[A-Z0-9][A-Z0-9._-]{0,15}\Z')
YUSHANG_NBS_DETAIL = re.compile(r'/xxgk/sjfb/fbrcb/[0-9]{6}/t[0-9]{8}_[0-9]+\.html\Z')
YUSHANG_MAX_BODY = 2_000_000
YUSHANG_PAGE_SIZE = 500  # The public endpoint clamps larger requests to 500.
YUSHANG_PAGE_CAP = 14
YUSHANG_TIMEOUT = 4.0
YUSHANG_BUDGET = 14.0
YUSHANG_MIN_GAP = 0.55
YUSHANG_CACHE_MAX = 48
YUSHANG_CACHE = OrderedDict()
YUSHANG_CACHE_LOCK = threading.Lock()
YUSHANG_HOST_LOCKS = {urlsplit(yushang_url).hostname: threading.Lock()
                     for yushang_url in (YUSHANG_EM, YUSHANG_SSE, YUSHANG_NBS, YUSHANG_FF)}
YUSHANG_HOST_LAST = {}
YUSHANG_HOST_BACKOFF = {}


class YushangNoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


YUSHANG_OPENER = build_opener(ProxyHandler({}), YushangNoRedirect())


def yushang_timestamp(yushang_value, yushang_allow_cn=False):
    if not isinstance(yushang_value, str):
        raise ValueError('时间格式无效')
    if yushang_allow_cn and YUSHANG_DATE.fullmatch(yushang_value):
        return datetime.combine(date.fromisoformat(yushang_value), yushang_clock(), YUSHANG_CN)
    if not re.fullmatch(YUSHANG_TIME.pattern + r'(?:Z|[+-][0-9]{2}:[0-9]{2})?', yushang_value):
        raise ValueError('时间格式无效')
    if re.search(r'[+-][0-9]{2}:[6-9][0-9]$', yushang_value):
        raise ValueError('时区分钟无效')
    yushang_time = datetime.fromisoformat(yushang_value.removesuffix('Z') + ('+00:00' if yushang_value.endswith('Z') else ''))
    if yushang_time.tzinfo is None:
        if not yushang_allow_cn:
            raise ValueError('时间必须包含时区')
        return yushang_time.replace(tzinfo=YUSHANG_CN)
    return yushang_time


def yushang_symbol(yushang_code):
    yushang_code = yushang_code.upper()
    if re.fullmatch(r'(?:SH|SZ|BJ)[0-9]{6}', yushang_code):
        yushang_code = yushang_code[2:]
    elif yushang_code.endswith(('.SH', '.SZ', '.BJ', '.SS', '.HK', '.US')):
        yushang_code = yushang_code.rsplit('.', 1)[0]
    if not YUSHANG_CODE.fullmatch(yushang_code):
        raise ValueError('symbol 格式无效')
    return yushang_code


def yushang_query(yushang_raw, yushang_now):
    if (not isinstance(yushang_raw, str) or len(yushang_raw) > 4096 or '#' in yushang_raw
            or re.search(r'%(?![0-9a-fA-F]{2})', yushang_raw)):
        raise ValueError('请传入不含问号和片段的原始查询串')
    yushang_args = {}
    yushang_pairs = parse_qsl(yushang_raw, keep_blank_values=True, strict_parsing=True,
                              encoding='utf-8', errors='strict', max_num_fields=len(YUSHANG_FIELDS)) if yushang_raw else []
    for yushang_key, yushang_value in yushang_pairs:
        if (yushang_key not in YUSHANG_FIELDS or yushang_key in yushang_args or not yushang_value.strip()
                or len(yushang_value) > (400 if yushang_key == 'symbol' else 160)
                or re.search(r'[\x00-\x1f\x7f]', yushang_value)):
            raise ValueError('查询参数未知、重复或格式无效')
        if yushang_key in ('limit', 'importance') and yushang_value != yushang_value.strip():
            raise ValueError(f'{yushang_key} 须为不带空格的整数')
        yushang_args[yushang_key] = yushang_value.strip()
    for yushang_key, yushang_options in (('market', YUSHANG_MARKETS), ('status', YUSHANG_STATES), ('sort', {'time', 'importance'})):
        if yushang_key in yushang_args and yushang_args[yushang_key].lower() not in yushang_options:
            raise ValueError(f'{yushang_key} 取值无效')
        if yushang_key in yushang_args:
            yushang_args[yushang_key] = yushang_args[yushang_key].lower()
    for yushang_key, yushang_max in (('limit', 500), ('importance', 5)):
        if yushang_key in yushang_args:
            yushang_number = yushang_args[yushang_key]
            if not re.fullmatch(r'[0-9]{1,3}', yushang_number) or not 1 <= int(yushang_number) <= yushang_max:
                raise ValueError(f'{yushang_key} 必须为 1–{yushang_max} 的整数')
            yushang_args[yushang_key] = int(yushang_number)
    for yushang_key in ('event_type', 'calendar_category', 'asset_class'):
        if yushang_key in yushang_args and not YUSHANG_TOKEN.fullmatch(yushang_args[yushang_key]):
            raise ValueError(f'{yushang_key} 格式无效')
    if len(yushang_args.get('sector', '')) > 40 or len(yushang_args.get('country', '')) > 80:
        raise ValueError('sector/country 超出长度限制')
    yushang_symbols = list(dict.fromkeys(yushang_symbol(yushang_part) for yushang_part in
                        re.split(r'[,，\s]+', yushang_args.get('symbol', '')) if yushang_part))
    if len(yushang_symbols) > 20 or ('symbol' in yushang_args and not yushang_symbols):
        raise ValueError('symbol 须含 1–20 个标的')
    yushang_args['symbols'] = yushang_symbols
    for yushang_key, yushang_offset in (('from_at', -1), ('to_at', 120 if yushang_symbols else 30)):
        yushang_value = yushang_args.get(yushang_key)
        if yushang_value and YUSHANG_DATE.fullmatch(yushang_value):
            yushang_date = date.fromisoformat(yushang_value)
            yushang_dt = datetime.combine(yushang_date, yushang_clock.max if yushang_key == 'to_at' else yushang_clock(), YUSHANG_CN)
        else:
            yushang_dt = yushang_timestamp(yushang_value) if yushang_value else yushang_now + timedelta(days=yushang_offset)
        if not 2000 <= yushang_dt.year <= 2099:
            raise ValueError('年份超出 2000–2099')
        yushang_args[yushang_key] = yushang_dt
    yushang_span = yushang_args['to_at'] - yushang_args['from_at']
    yushang_holiday_only = (yushang_args.get('event_type') == 'event.market_holiday' or
                            yushang_args.get('calendar_category') == 'holiday')
    if yushang_span < timedelta() or yushang_span > timedelta(days=740 if yushang_holiday_only else 180):
        raise ValueError('起止时间倒置或超出 180 天（仅查休市 740 天）')
    return yushang_args


def yushang_transport(yushang_url, yushang_referer, yushang_deadline):
    yushang_remaining = yushang_deadline - time.monotonic()
    if yushang_remaining <= 0:
        raise RuntimeError('请求预算用尽')
    yushang_headers = {'User-Agent': 'Antitone-Selfhosted/1.0 (financial-calendar)', 'Accept': '*/*'}
    if yushang_referer:
        yushang_headers['Referer'] = yushang_referer
    yushang_req = Request(yushang_url, headers=yushang_headers)
    with YUSHANG_OPENER.open(yushang_req, timeout=min(YUSHANG_TIMEOUT, yushang_remaining)) as yushang_resp:
        yushang_data = bytearray()
        yushang_length = yushang_resp.length  # None for a response without a canonical Content-Length.
        if yushang_length is not None and yushang_length > YUSHANG_MAX_BODY:
            raise RuntimeError('上游正文超限')
        while time.monotonic() < yushang_deadline:
            yushang_chunk = yushang_resp.read1(65536)
            if not yushang_chunk:
                if yushang_length is not None and len(yushang_data) != yushang_length:
                    raise RuntimeError('上游正文被截断')
                return bytes(yushang_data)
            yushang_data.extend(yushang_chunk)
            if len(yushang_data) > YUSHANG_MAX_BODY:
                raise RuntimeError('上游正文超限')
    raise RuntimeError('上游读取超时')


def yushang_fetch(yushang_url, yushang_ttl, yushang_deadline, yushang_referer=None):
    yushang_parts = urlsplit(yushang_url)
    yushang_fixed = yushang_url in (YUSHANG_SSE, YUSHANG_NBS, YUSHANG_FF)
    yushang_em = yushang_url.startswith(YUSHANG_EM + '?')
    yushang_nbs = (yushang_parts.netloc == 'www.stats.gov.cn' and not yushang_parts.query
                   and YUSHANG_NBS_DETAIL.fullmatch(yushang_parts.path))
    if yushang_parts.scheme != 'https' or yushang_parts.fragment or not (yushang_fixed or yushang_em or yushang_nbs):
        raise RuntimeError('上游地址不在允许清单')
    yushang_host = yushang_parts.hostname
    yushang_lock = YUSHANG_HOST_LOCKS[yushang_host]
    if not yushang_lock.acquire(timeout=max(0, yushang_deadline - time.monotonic())):
        raise RuntimeError('等待上游限频队列超时')
    try:
        yushang_now = time.monotonic()
        with YUSHANG_CACHE_LOCK:
            yushang_entry = YUSHANG_CACHE.get(yushang_url)
            if yushang_entry and yushang_now < yushang_entry[0]:
                YUSHANG_CACHE.move_to_end(yushang_url)
                return yushang_entry[1]
        if yushang_now < YUSHANG_HOST_BACKOFF.get(yushang_host, 0):
            raise RuntimeError('上游失败或限流，处于退避期')
        yushang_delay = YUSHANG_HOST_LAST.get(yushang_host, 0) + YUSHANG_MIN_GAP - yushang_now
        if yushang_now + max(0, yushang_delay) >= yushang_deadline:
            raise RuntimeError('请求预算用尽')
        if yushang_delay > 0:
            time.sleep(yushang_delay)
        YUSHANG_HOST_LAST[yushang_host] = time.monotonic()
        try:
            yushang_body = yushang_transport(yushang_url, yushang_referer,
                                             min(yushang_deadline, time.monotonic() + YUSHANG_TIMEOUT))
        except HTTPError as yushang_exc:
            if yushang_exc.code == 429:
                yushang_retry = yushang_exc.headers.get('Retry-After', '') if yushang_exc.headers else ''
                yushang_wait = max(60, min(3600, int(yushang_retry))) if re.fullmatch(r'[0-9]{1,6}', yushang_retry) else 60
                YUSHANG_HOST_BACKOFF[yushang_host] = time.monotonic() + yushang_wait
            elif yushang_exc.code >= 500 or yushang_exc.code in (401, 403):
                YUSHANG_HOST_BACKOFF[yushang_host] = time.monotonic() + 60
            yushang_exc.close()
            raise RuntimeError(f'HTTP {yushang_exc.code}') from yushang_exc
        except (OSError, HTTPException, RuntimeError) as yushang_exc:
            YUSHANG_HOST_BACKOFF[yushang_host] = time.monotonic() + 30
            raise RuntimeError(f'上游传输失败（{type(yushang_exc).__name__}）') from yushang_exc
        with YUSHANG_CACHE_LOCK:
            YUSHANG_CACHE[yushang_url] = (time.monotonic() + yushang_ttl, yushang_body)
            YUSHANG_CACHE.move_to_end(yushang_url)
            while len(YUSHANG_CACHE) > YUSHANG_CACHE_MAX:
                YUSHANG_CACHE.popitem(last=False)
        return yushang_body
    finally:
        yushang_lock.release()


class YushangHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.yushang_text = []
        self.yushang_rows = []
        self.yushang_links = []
        self.yushang_article_titles = []
        self.yushang_row = None
        self.yushang_cell = None
        self.yushang_link = None
        self.yushang_skip = None

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style'):
            self.yushang_skip = tag
        if tag == 'tr':
            self.yushang_row = []
        elif tag in ('td', 'th') and self.yushang_row is not None:
            self.yushang_cell = []
        elif tag == 'a':
            self.yushang_link = (dict(attrs).get('href') or '', [])
        elif tag == 'meta':
            yushang_attrs = dict(attrs)
            if (yushang_attrs.get('name') or '').lower() == 'articletitle' and yushang_attrs.get('content'):
                self.yushang_article_titles.append(yushang_attrs['content'])

    def handle_data(self, data):
        if self.yushang_skip:
            return
        yushang_value = data.strip()
        if yushang_value:
            self.yushang_text.append(yushang_value)
            if self.yushang_cell is not None:
                self.yushang_cell.append(yushang_value)
            if self.yushang_link is not None:
                self.yushang_link[1].append(yushang_value)

    def handle_endtag(self, tag):
        if self.yushang_skip == tag:
            self.yushang_skip = None
        if tag in ('td', 'th') and self.yushang_cell is not None and self.yushang_row is not None:
            self.yushang_row.append(' '.join(self.yushang_cell))
            self.yushang_cell = None
        elif tag == 'tr' and self.yushang_row is not None:
            self.yushang_rows.append(self.yushang_row)
            self.yushang_row = None
            self.yushang_cell = None
        elif tag == 'a' and self.yushang_link is not None:
            self.yushang_links.append((self.yushang_link[0], ''.join(self.yushang_link[1])))
            self.yushang_link = None


def yushang_json(yushang_body):
    try:
        return json.loads(yushang_body)
    except RecursionError as yushang_exc:
        raise ValueError('JSON 嵌套过深') from yushang_exc


def yushang_html(yushang_body):
    yushang_parsed = YushangHTML()
    yushang_parsed.feed(yushang_body.decode('utf-8-sig'))
    yushang_parsed.close()
    return yushang_parsed


def yushang_event(yushang_id, yushang_event_type, yushang_category, yushang_market, yushang_title,
                  yushang_at, yushang_importance, yushang_source, yushang_url, **yushang_details):
    yushang_code = yushang_details.get('symbol')
    return {'id': yushang_id, 'external_id': yushang_id, 'event_type': yushang_event_type,
            'calendar_category': yushang_category, 'market': yushang_market,
            'asset_class': 'macro' if yushang_category == 'macro' else 'equity',
            'title': yushang_title[:300], 'scheduled_at': yushang_at.isoformat(), 'importance': yushang_importance,
            'country': 'CN' if yushang_market == 'cn' else None, 'currency': 'CNY' if yushang_market == 'cn' else None,
            'status': 'scheduled', 'actual_at': None, 'symbol': None, 'tickers': [yushang_code] if yushang_code else [],
            'sector': None, 'source_name': yushang_source, 'source_url': yushang_url, 'notes': None,
            'market_status': None, 'close_time': None, 'timezone': 'Asia/Shanghai' if yushang_market == 'cn' else None,
            'date_only': False, 'actual_value': None, 'previous_value': None, 'forecast_value': None,
            **yushang_details}


def yushang_id(yushang_source, *yushang_keys):
    yushang_digest = hashlib.sha256(json.dumps(yushang_keys, ensure_ascii=False).encode()).hexdigest()[:24]
    return f'{yushang_source}:{yushang_digest}'


def yushang_holiday_event(yushang_day, yushang_name, yushang_source, yushang_url, yushang_today):
    return yushang_event(f'cn-holiday:{yushang_day.isoformat()}', 'event.market_holiday', 'holiday', 'cn',
                         f'A股休市：{yushang_name}', datetime.combine(yushang_day, yushang_clock(), YUSHANG_CN),
                         4, yushang_source, yushang_url, market_status='closed', date_only=True,
                         status='released' if yushang_day < yushang_today else 'scheduled')


def yushang_sse(yushang_body):
    yushang_text = re.sub(r'\s+', '', ' '.join(yushang_html(yushang_body).yushang_text))
    yushang_annual = yushang_text.partition('年度休市安排')[2].partition('相关公告')[0]
    yushang_sections = list(re.finditer(r'(20[0-9]{2})年(?:度)?休市安排', yushang_annual))
    yushang_result = {}
    for yushang_i, yushang_marker in enumerate(yushang_sections):
        yushang_year = int(yushang_marker[1])
        yushang_end = yushang_sections[yushang_i + 1].start() if yushang_i + 1 < len(yushang_sections) else len(yushang_annual)
        yushang_text = yushang_annual[yushang_marker.end():yushang_end]
        yushang_names = set()
        yushang_days = {}
        for yushang_match in re.finditer(r'([\u4e00-\u9fff、]{2,13})[：:]([^。]*?休市)(?=[，,。]|$)', yushang_text):
            yushang_name = yushang_match[1]
            # Restrict to the declared annual holiday clauses; ordinary weekends are not events.
            yushang_group = set(yushang_name.split('、'))
            if not yushang_group <= set(YUSHANG_HOLIDAY_NAMES):
                continue
            yushang_range = re.fullmatch(r'([0-9]{1,2})月([0-9]{1,2})日(?:[（(][^）)]*[）)])?'
                                          r'(?:(?:至|到)(?:([0-9]{1,2})月)?([0-9]{1,2})日(?:[（(][^）)]*[）)])?)?休市',
                                          yushang_match[2])
            if not yushang_range or yushang_group & yushang_names:
                continue
            yushang_m, yushang_d, yushang_m2, yushang_d2 = yushang_range.groups()
            try:
                yushang_from = date(yushang_year, int(yushang_m), int(yushang_d))
                yushang_to = date(yushang_year, int(yushang_m2 or yushang_m), int(yushang_d2 or yushang_d))
            except ValueError:
                continue
            yushang_weekdays = re.findall(r'星期([一二三四五六日天])', yushang_match[2])
            yushang_week = ('一', '二', '三', '四', '五', '六', '日天')
            if (not 0 <= (yushang_to - yushang_from).days <= 15 or
                    (yushang_weekdays and (yushang_weekdays[0] not in yushang_week[yushang_from.weekday()] or
                     yushang_weekdays[-1] not in yushang_week[(yushang_to if len(yushang_weekdays) > 1 else yushang_from).weekday()]))):
                continue
            yushang_names.update(yushang_group)
            for yushang_delta in range((yushang_to - yushang_from).days + 1):
                yushang_day = yushang_from + timedelta(days=yushang_delta)
                if yushang_day in yushang_days:
                    yushang_days[yushang_day] = '、'.join(dict.fromkeys((yushang_days[yushang_day], yushang_name)))
                else:
                    yushang_days[yushang_day] = yushang_name
        if yushang_names == set(YUSHANG_HOLIDAY_NAMES):
            yushang_result[yushang_year] = yushang_days
    if not yushang_result:
        raise RuntimeError('上交所页面缺明确年份或完整节假日表')
    return yushang_result


def yushang_nbs_urls(yushang_body):
    yushang_urls = {}
    for yushang_href, yushang_title in yushang_html(yushang_body).yushang_links:
        yushang_year = re.match(r'(20[0-9]{2})年.*统计信息发布日程表', re.sub(r'\s+', '', yushang_title))
        if not yushang_year:
            continue
        yushang_url = urljoin(YUSHANG_NBS, yushang_href)
        yushang_parts = urlsplit(yushang_url)
        if (yushang_parts.scheme == 'https' and yushang_parts.netloc == 'www.stats.gov.cn' and not yushang_parts.query
                and not yushang_parts.fragment and YUSHANG_NBS_DETAIL.fullmatch(yushang_parts.path)):
            yushang_urls.setdefault(int(yushang_year[1]), yushang_url)
    if not yushang_urls:
        raise RuntimeError('统计局年表索引结构不符')
    return yushang_urls


def yushang_nbs_events(yushang_body, yushang_year, yushang_url):
    yushang_doc = yushang_html(yushang_body)
    yushang_titles = yushang_doc.yushang_article_titles or yushang_doc.yushang_text
    if not any(re.fullmatch(rf'{yushang_year}年[^。]{{0,35}}统计信息发布日程表', re.sub(r'\s+', '', yushang_title))
               for yushang_title in yushang_titles):
        raise RuntimeError('统计局发布年表年份不符')
    yushang_rows = yushang_doc.yushang_rows
    yushang_events = []
    yushang_bad = 0
    yushang_expected = ['序号', '内容'] + [f'{yushang_month}月' for yushang_month in range(1, 13)]
    yushang_header = next((yushang_i for yushang_i, yushang_row in enumerate(yushang_rows)
                           if [re.sub(r'\s+', '', yushang_cell) for yushang_cell in yushang_row] == yushang_expected), None)
    if yushang_header is None:
        raise RuntimeError('统计局发布年表月份表头不符')
    yushang_previous = 0
    for yushang_i in range(yushang_header + 1, len(yushang_rows)):
        yushang_row = yushang_rows[yushang_i]
        if not yushang_row or not re.fullmatch(r'[0-9]{1,2}', yushang_row[0]):
            continue
        yushang_row_number = int(yushang_row[0])
        if yushang_row_number != yushang_previous + 1:
            yushang_bad += 1
        yushang_previous = yushang_row_number
        if len(yushang_row) != 14 or yushang_i + 1 >= len(yushang_rows):
            yushang_bad += 1
            continue
        yushang_title = yushang_row[1]
        yushang_groups = []
        try:
            for yushang_month, yushang_cell in enumerate(yushang_row[2:], 1):
                yushang_matches = re.findall(r'([0-9]{1,2})\s*/\s*([一二三四五六日天])', yushang_cell)
                yushang_dates = []
                for yushang_d, yushang_weekday in yushang_matches:
                    yushang_date = date(yushang_year, yushang_month, int(yushang_d))
                    if yushang_weekday not in ('一', '二', '三', '四', '五', '六', '日天')[yushang_date.weekday()]:
                        raise ValueError('日期星期不一致')
                    yushang_dates.append(yushang_date)
                if yushang_dates:
                    yushang_groups.append(yushang_dates)
                elif yushang_cell.strip(' .…—-－／/'):
                    raise ValueError('日期格未识别')
            yushang_times = yushang_rows[yushang_i + 1]
            if len(yushang_times) != len(yushang_groups) or not yushang_groups:
                raise ValueError('月份和时刻不对应')
            yushang_parsed = []
            for yushang_dates, yushang_cell in zip(yushang_groups, yushang_times):
                yushang_clocks = re.findall(r'([0-9]{1,2})\s*[:：]\s*([0-9]{2})', yushang_cell)
                if len(yushang_clocks) not in (1, len(yushang_dates)):
                    raise ValueError('时刻不对应')
                for yushang_j, yushang_date in enumerate(yushang_dates):
                    yushang_time = yushang_clock(*map(int, yushang_clocks[yushang_j if len(yushang_clocks) > 1 else 0]))
                    yushang_parsed.append(datetime.combine(yushang_date, yushang_time, YUSHANG_CN))
        except ValueError:
            yushang_bad += 1
            continue
        for yushang_at in yushang_parsed:
            yushang_inflation = '价格指数' in yushang_title and ('居民消费' in yushang_title or '工业生产者' in yushang_title)
            yushang_gdp = yushang_title == '国民经济运行情况' and yushang_at.month in (1, 4, 7, 10)
            yushang_type = 'event.inflation' if yushang_inflation else 'event.gdp' if yushang_gdp else 'event.macro_release'
            yushang_events.append(yushang_event(yushang_id('nbs', yushang_title, yushang_at.date().isoformat()),
                                   yushang_type, 'macro', 'cn', yushang_title, yushang_at,
                                   5 if yushang_inflation or yushang_gdp else 4 if '采购经理指数' in yushang_title or yushang_title == '国民经济运行情况' else 3,
                                   '国家统计局主要统计信息发布日程表', yushang_url, notes='官方初步计划，届时可能调整；不标记实际发布。'))
    if not yushang_events:
        raise RuntimeError('统计局发布年表未解析到日程')
    if not any(yushang_row and yushang_row[0].startswith('注') for yushang_row in yushang_rows[yushang_header + 1:]):
        yushang_bad += 1  # No table end marker; cannot assert complete coverage of the publication.
    return yushang_events, yushang_bad


def yushang_report_event(yushang_row, yushang_kind):
    if not isinstance(yushang_row, dict):
        raise ValueError('行结构无效')
    yushang_report, yushang_column, yushang_url, yushang_event_type, yushang_label = YUSHANG_REPORTS[yushang_kind]
    yushang_code = yushang_row.get('SECURITY_CODE')
    yushang_secucode = yushang_row.get('SECUCODE')
    yushang_name = yushang_row.get('SECURITY_NAME_ABBR')
    if not (isinstance(yushang_code, str) and re.fullmatch(r'[0-9]{6}', yushang_code)
            and isinstance(yushang_secucode, str) and re.fullmatch(re.escape(yushang_code) + r'\.(?:SH|SZ|BJ)', yushang_secucode)
            and isinstance(yushang_name, str) and yushang_name.strip()):
        raise ValueError('A股证券字段无效')
    yushang_at = yushang_timestamp(yushang_row.get(yushang_column), True).astimezone(YUSHANG_CN)
    yushang_actual = None
    yushang_sector = None
    yushang_keys = (yushang_secucode, yushang_at.date().isoformat())
    if yushang_kind == 'earnings':
        yushang_type = yushang_row.get('REPORT_TYPE_NAME')
        yushang_period = yushang_row.get('REPORT_DATE')
        yushang_published = str(yushang_row.get('IS_PUBLISH'))
        if not isinstance(yushang_type, str) or not yushang_type.strip() or yushang_published not in ('0', '1'):
            raise ValueError('财报类型或披露状态缺失')
        yushang_keys = (yushang_secucode, yushang_timestamp(yushang_period, True).date().isoformat())
        if yushang_published == '1':
            yushang_actual = yushang_timestamp(yushang_row.get('ACTUAL_PUBLISH_DATE'), True).astimezone(YUSHANG_CN)
            yushang_at = yushang_actual
        yushang_label = f'{yushang_type.strip()}{"已披露" if yushang_actual else "预约披露"}'
        yushang_sector = yushang_row.get('BOARD_NAME')
    else:
        yushang_detail = yushang_row.get('FREE_SHARES_TYPE' if yushang_kind == 'unlock' else 'DATE_TYPE')
        if yushang_kind == 'equity' and not (isinstance(yushang_detail, str) and yushang_detail.strip()):
            raise ValueError('新股事件阶段缺失')
        if isinstance(yushang_detail, str) and yushang_detail.strip():
            yushang_keys += (yushang_detail.strip(),)
            yushang_label = f'解禁：{yushang_detail.strip()}' if yushang_kind == 'unlock' else yushang_detail.strip()
    return yushang_event(yushang_id(yushang_report.lower(), *yushang_keys), yushang_event_type, yushang_kind,
              'cn', f'{yushang_name.strip()}（{yushang_code}）{yushang_label}', yushang_at,
              4 if yushang_kind == 'equity' else 3, f'东方财富 A股{YUSHANG_REPORTS[yushang_kind][4]}', yushang_url,
              actual_at=yushang_actual.isoformat() if yushang_actual else None, status='released' if yushang_actual else 'scheduled',
              sector=yushang_sector.strip()[:80] or None if isinstance(yushang_sector, str) else None,
              symbol=yushang_code, date_only=yushang_at.time() == yushang_clock())


def yushang_eastmoney(yushang_kind, yushang_from, yushang_to, yushang_symbols, yushang_deadline):
    yushang_report, yushang_col, yushang_ref, _, _ = YUSHANG_REPORTS[yushang_kind]
    yushang_filters = f"({yushang_col}>='{yushang_from}')({yushang_col}<'{yushang_to + timedelta(days=1)}')"
    if yushang_symbols:
        yushang_codes = sorted(set(yushang_code for yushang_code in yushang_symbols if re.fullmatch(r'[0-9]{6}', yushang_code)))
        if not yushang_codes:
            return [], []
        yushang_filters += '(SECURITY_CODE in (' + ','.join(f'"{yushang_code}"' for yushang_code in yushang_codes) + '))'
    yushang_events = []
    yushang_issues = []
    yushang_total = None
    yushang_seen = 0
    yushang_fingerprints = set()
    yushang_bad = 0
    for yushang_page in range(1, YUSHANG_PAGE_CAP + 1):
        try:
            yushang_params = {'reportName': yushang_report, 'columns': 'ALL',
                              'sortColumns': yushang_col + ',SECURITY_CODE', 'sortTypes': '1,1', 'source': 'SECURITIES',
                              'client': 'WEB', 'pageNumber': yushang_page, 'pageSize': YUSHANG_PAGE_SIZE, 'filter': yushang_filters}
            yushang_body = yushang_fetch(YUSHANG_EM + '?' + urlencode(yushang_params), 900, yushang_deadline, yushang_ref)
            yushang_data = yushang_json(yushang_body)
            if not isinstance(yushang_data, dict):
                raise ValueError('响应不是对象')
            if yushang_page == 1 and yushang_data.get('code') == 9201 and yushang_data.get('result') is None:
                return [], []
            yushang_result = yushang_data.get('result')
            if yushang_data.get('success') is not True or not isinstance(yushang_result, dict):
                raise ValueError('响应未报告成功')
            yushang_rows = yushang_result.get('data')
            yushang_pages = yushang_result.get('pages')
            yushang_count = yushang_result.get('count')
            if (not isinstance(yushang_rows, list) or type(yushang_pages) is not int or type(yushang_count) is not int
                    or yushang_pages < 0 or yushang_count < 0 or len(yushang_rows) > YUSHANG_PAGE_SIZE
                    or (not yushang_rows and yushang_count != 0) or (yushang_page > yushang_pages and yushang_count != 0)):
                raise ValueError('分页格式无效')
            if yushang_total is None:
                yushang_total = (yushang_pages, yushang_count)
            elif yushang_total != (yushang_pages, yushang_count):
                raise ValueError('翻页期间数据总量发生变化')
            yushang_fingerprint = hashlib.sha256(json.dumps(yushang_rows, sort_keys=True).encode()).digest()
            if yushang_fingerprint in yushang_fingerprints:
                raise ValueError('上游重复返回同一页')
            yushang_fingerprints.add(yushang_fingerprint)
            yushang_seen += len(yushang_rows)
            for yushang_row in yushang_rows:
                try:
                    yushang_events.append(yushang_report_event(yushang_row, yushang_kind))
                except (ValueError, OverflowError):
                    yushang_bad += 1
            if yushang_page >= yushang_pages:
                if yushang_seen != yushang_count:
                    yushang_issues.append('分页行数未达到上游记录数')
                break
        except (ValueError, RuntimeError) as yushang_exc:
            if yushang_page == 1:
                raise RuntimeError(f'东方财富第 1 页不可用：{yushang_exc}') from yushang_exc
            yushang_issues.append(f'第 {yushang_page} 页不可用：{yushang_exc}')
            break
    else:
        yushang_issues.append(f'达到 {YUSHANG_PAGE_CAP} 页上限')
    if yushang_bad:
        yushang_issues.append(f'{yushang_bad} 行未识别')
    if yushang_bad and not yushang_events:
        raise RuntimeError('东方财富返回的行均未识别')
    return yushang_events, yushang_issues


def yushang_ff(yushang_body):
    yushang_rows = yushang_json(yushang_body)
    if not isinstance(yushang_rows, list) or not yushang_rows or len(yushang_rows) > 2000:
        raise RuntimeError('每周宏观导出未找到有效数组')
    yushang_events = []
    yushang_bad = 0
    yushang_weeks = set()
    yushang_zone = None
    for yushang_row in yushang_rows:
        try:
            if not isinstance(yushang_row, dict):
                raise ValueError('行结构无效')
            yushang_title, yushang_currency = yushang_row.get('title'), yushang_row.get('country')
            yushang_impact = yushang_row.get('impact')
            yushang_at = yushang_timestamp(yushang_row.get('date'))
            if (not isinstance(yushang_title, str) or not yushang_title.strip() or not isinstance(yushang_currency, str)
                    or not 2000 <= yushang_at.year <= 2099 or not re.fullmatch(r'[A-Z]{3}', yushang_currency)
                    or yushang_impact not in ('Holiday', 'High', 'Medium', 'Low')):
                raise ValueError('事件字段无效')
        except (ValueError, OverflowError):
            yushang_bad += 1
            continue
        yushang_day = yushang_at.date()
        yushang_weeks.add(yushang_day - timedelta(days=(yushang_day.weekday() + 1) % 7))
        yushang_zone = yushang_at.tzinfo
        if yushang_impact == 'Holiday':
            continue  # Bank holidays in this export are not exchange closures.
        yushang_title = yushang_title.strip()
        yushang_type = 'event.macro_release'
        for yushang_rx, yushang_kind in ((r'interest rate|rate decision', 'rate_decision'),
                   (r'\b(?:CPI|PPI|inflation)\b', 'inflation'), (r'\bGDP\b', 'gdp'),
                   (r'employment|non.farm|jobless', 'employment')):
            if re.search(yushang_rx, yushang_title, re.I):
                yushang_type = 'event.' + yushang_kind
                break
        yushang_values = {f'{yushang_key}_value': yushang_row[yushang_key].strip()[:120]
                         for yushang_key in ('actual', 'forecast', 'previous')
                         if isinstance(yushang_row.get(yushang_key), str) and yushang_row[yushang_key].strip()}
        yushang_events.append(yushang_event(yushang_id('ff', yushang_title, yushang_currency, yushang_at.isoformat()),
                       yushang_type, 'macro', 'global', yushang_title, yushang_at,
                       {'High': 5, 'Medium': 3, 'Low': 1}[yushang_impact], 'Forex Factory 每周日历导出', YUSHANG_FF_PAGE,
                       currency=yushang_currency, status='released' if 'actual_value' in yushang_values else 'scheduled', **yushang_values))
    if len(yushang_weeks) != 1 or not yushang_events:
        raise RuntimeError('每周宏观导出不含可识别的单周宏观日程')
    yushang_sunday = next(iter(yushang_weeks))
    return yushang_events, yushang_sunday, yushang_zone, yushang_bad


def yushang_attribution(yushang_row):
    yushang_name, yushang_url = yushang_row.get('source_name'), yushang_row.get('source_url')
    if not isinstance(yushang_name, str) or not yushang_name.strip() or not isinstance(yushang_url, str) or len(yushang_url) > 2000:
        raise ValueError('来源名称或链接缺失')
    yushang_parts = urlsplit(yushang_url)
    if yushang_parts.scheme != 'https' or not yushang_parts.hostname or yushang_parts.username is not None:
        raise ValueError('来源必须为无凭据的 HTTPS 链接（链接不抓取）')
    return yushang_name.strip()[:200], yushang_url


def yushang_local(yushang_path):
    # Read only a normal file; do not hang a route on an accidentally configured pipe.
    yushang_fd = os.open(yushang_path, os.O_RDONLY | getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_BINARY', 0))
    with os.fdopen(yushang_fd, 'rb') as yushang_stream:
        if not stat.S_ISREG(os.fstat(yushang_stream.fileno()).st_mode):
            raise ValueError('本地来源必须为普通文件')
        yushang_body = yushang_stream.read(YUSHANG_MAX_BODY + 1)
    if len(yushang_body) > YUSHANG_MAX_BODY:
        raise ValueError('本地文件超限')
    yushang_data = yushang_json(yushang_body)
    if (not isinstance(yushang_data, dict) or type(yushang_data.get('version')) is not int or yushang_data['version'] != 1
            or not isinstance(yushang_data.get('events', []), list)
            or not isinstance(yushang_data.get('cn_holiday_years', []), list)):
        raise ValueError('本地文件须为版号 1 的事件对象')
    yushang_events = []
    yushang_years = {}
    for yushang_row in yushang_data.get('events', []):
        if not isinstance(yushang_row, dict):
            raise ValueError('本地事件不是对象')
        yushang_source, yushang_url = yushang_attribution(yushang_row)
        yushang_market = yushang_row.get('market')
        yushang_category = yushang_row.get('calendar_category')
        yushang_type = yushang_row.get('event_type')
        yushang_title = yushang_row.get('title')
        yushang_importance = yushang_row.get('importance', 3)
        yushang_state = yushang_row.get('status', 'scheduled')
        yushang_day_only = yushang_row.get('date_only', False)
        if (not isinstance(yushang_market, str) or yushang_market not in YUSHANG_MARKETS
                or not isinstance(yushang_category, str) or not YUSHANG_TOKEN.fullmatch(yushang_category)
                or not isinstance(yushang_type, str) or not YUSHANG_TOKEN.fullmatch(yushang_type)
                or yushang_category == 'holiday' or yushang_type == 'event.market_holiday'
                or not isinstance(yushang_title, str) or not yushang_title.strip()
                or type(yushang_importance) is not int or not 1 <= yushang_importance <= 5
                or not isinstance(yushang_state, str) or yushang_state not in YUSHANG_STATES or type(yushang_day_only) is not bool):
            raise ValueError('本地事件必填字段无效；休市须放入 cn_holiday_years')
        yushang_at = yushang_timestamp(yushang_row.get('scheduled_at'))
        if not 2000 <= yushang_at.year <= 2099:
            raise ValueError('本地事件时间越界')
        yushang_optional = {}
        for yushang_key in ('country', 'currency', 'sector', 'notes', 'actual_value', 'previous_value', 'forecast_value'):
            yushang_value = yushang_row.get(yushang_key)
            if yushang_value is not None and not isinstance(yushang_value, str):
                raise ValueError('本地事件选填字段不是文本')
            if yushang_value and yushang_value.strip():
                yushang_optional[yushang_key] = yushang_value.strip()[:300]
        if 'symbol' in yushang_row:
            if not isinstance(yushang_row['symbol'], str):
                raise ValueError('本地 symbol 无效')
            yushang_optional['symbol'] = yushang_symbol(yushang_row['symbol'])
        if yushang_row.get('actual_at') is not None:
            yushang_optional['actual_at'] = yushang_timestamp(yushang_row['actual_at']).isoformat()
        yushang_events.append(yushang_event(yushang_id('local', yushang_market, yushang_type, yushang_title, yushang_at.isoformat()),
                        yushang_type, yushang_category, yushang_market, yushang_title.strip(), yushang_at, yushang_importance,
                        yushang_source, yushang_url, date_only=yushang_day_only, status=yushang_state, **yushang_optional))
    for yushang_year_row in yushang_data.get('cn_holiday_years', []):
        if not isinstance(yushang_year_row, dict):
            raise ValueError('本地休市年度不是对象')
        yushang_source, yushang_url = yushang_attribution(yushang_year_row)
        yushang_year = yushang_year_row.get('year')
        yushang_closures = yushang_year_row.get('closures')
        if (type(yushang_year) is not int or not 2000 <= yushang_year <= 2099 or yushang_year in yushang_years
                or yushang_year_row.get('complete') is not True or not isinstance(yushang_closures, list)
                or not 7 <= len(yushang_closures) <= 90):
            raise ValueError('本地休市需经维护者确认完整官方年度表')
        yushang_days = {}
        for yushang_row in yushang_closures:
            if not isinstance(yushang_row, dict) or not isinstance(yushang_row.get('date'), str) or not isinstance(yushang_row.get('name'), str):
                raise ValueError('本地休市日期行无效')
            yushang_day = date.fromisoformat(yushang_row['date'])
            yushang_name = yushang_row['name'].strip()
            if (not YUSHANG_DATE.fullmatch(yushang_row['date']) or yushang_day.year != yushang_year
                    or yushang_day in yushang_days or not yushang_name):
                raise ValueError('本地休市日期越界、重复或缺名称')
            yushang_days[yushang_day] = yushang_name[:200]
        yushang_years[yushang_year] = (yushang_days, yushang_source, yushang_url)
    return yushang_events, yushang_years


def yushang_match(yushang_event_row, yushang_args):
    yushang_at = datetime.fromisoformat(yushang_event_row['scheduled_at'])
    if not yushang_args['from_at'] <= yushang_at <= yushang_args['to_at']:
        return False
    for yushang_key in ('market', 'event_type', 'calendar_category', 'asset_class', 'status', 'country'):
        if yushang_key in yushang_args and yushang_args[yushang_key] != yushang_event_row.get(yushang_key):
            return False
    return (yushang_event_row['importance'] >= yushang_args.get('importance', 1)
            and (not yushang_args['symbols'] or yushang_event_row['symbol'] in yushang_args['symbols'])
            and (not yushang_args.get('sector') or yushang_args['sector'].casefold() in (yushang_event_row['sector'] or '').casefold()))


def yushang_calendar_request(query: str) -> dict:
    """Return JSON-serializable calendar data; missing coverage is explicit, never an open-day assertion."""
    yushang_now = datetime.now(timezone.utc)
    yushang_args = yushang_query(query, yushang_now)
    yushang_from, yushang_to = (yushang_args[yushang_key].astimezone(YUSHANG_CN).date() for yushang_key in ('from_at', 'to_at'))
    yushang_years = set(range(yushang_from.year, yushang_to.year + 1))
    yushang_deadline = time.monotonic() + YUSHANG_BUDGET
    yushang_coverage = {}
    yushang_items = {}
    yushang_holiday = None
    yushang_local_years = {}
    yushang_path = os.environ.get('YUSHANG_CALENDAR_FILE')
    yushang_offline = os.environ.get('YUSHANG_CALENDAR_OFFLINE') == '1'

    def yushang_record(yushang_key, yushang_status, yushang_reason=None, **yushang_info):
        yushang_coverage[yushang_key] = {'status': yushang_status, **yushang_info}
        if yushang_reason:
            yushang_coverage[yushang_key]['reason'] = yushang_reason

    def yushang_accept(yushang_events):
        for yushang_row in yushang_events:
            if yushang_match(yushang_row, yushang_args):
                yushang_prior = yushang_items.get(yushang_row['id'])
                if not yushang_prior or (yushang_prior['status'] != 'released' and yushang_row['status'] == 'released'):
                    yushang_items[yushang_row['id']] = yushang_row

    def yushang_selected(yushang_market, yushang_category, yushang_types, yushang_has_symbols=False, yushang_has_sector=False):
        return (yushang_args.get('market', yushang_market) == yushang_market
                and yushang_args.get('calendar_category', yushang_category) == yushang_category
                and ('event_type' not in yushang_args or yushang_args['event_type'] in yushang_types)
                and yushang_args.get('asset_class', 'macro' if yushang_category == 'macro' else 'equity') == ('macro' if yushang_category == 'macro' else 'equity')
                and (not yushang_args['symbols'] or yushang_has_symbols)
                and (not yushang_args.get('sector') or yushang_has_sector))

    if yushang_path:
        try:
            yushang_events, yushang_local_years = yushang_local(yushang_path)
            yushang_accept(yushang_events)
            yushang_record('local', 'ok', event_count=len(yushang_events))
        except OSError as yushang_exc:
            yushang_record('local', 'missing', f'本地配置不可读（{type(yushang_exc).__name__}）')
        except (ValueError, OverflowError) as yushang_exc:
            yushang_record('local', 'missing', f'本地配置不符合版号 1（{type(yushang_exc).__name__}）')

    if yushang_selected('cn', 'holiday', {'event.market_holiday'}):
        yushang_year_data = dict(yushang_local_years)
        yushang_reason = '未开启联网' if yushang_offline else None
        if not yushang_offline:
            try:
                yushang_annual = yushang_sse(yushang_fetch(YUSHANG_SSE, 3600, yushang_deadline))
                for yushang_year, yushang_days in yushang_annual.items():
                    yushang_year_data[yushang_year] = (yushang_days, '上海证券交易所 A股年度休市安排', YUSHANG_SSE)
            except (ValueError, RuntimeError) as yushang_exc:
                yushang_reason = str(yushang_exc)
        yushang_covered = sorted(yushang_years & yushang_year_data.keys())
        yushang_missing = sorted(yushang_years - yushang_year_data.keys())
        yushang_closed = []
        for yushang_year in yushang_covered:
            yushang_days, yushang_source, yushang_url = yushang_year_data[yushang_year]
            for yushang_day, yushang_name in sorted(yushang_days.items()):
                if yushang_from <= yushang_day <= yushang_to:
                    yushang_closed.append(yushang_day.isoformat())
                    yushang_accept([yushang_holiday_event(yushang_day, yushang_name, yushang_source, yushang_url,
                                                         yushang_now.astimezone(YUSHANG_CN).date())])
        yushang_holiday = {'status': 'ok' if not yushang_missing else 'partial' if yushang_covered else 'missing',
                           'covered_years': yushang_covered, 'missing_years': yushang_missing, 'closed_dates': yushang_closed,
                           'from_date': yushang_from.isoformat(), 'to_date': yushang_to.isoformat()}
        yushang_record('cn_holiday', yushang_holiday['status'],
                       (yushang_reason or '未找到明确对应年份的完整年度表') if yushang_missing else None,
                       sources={str(yushang_year): yushang_year_data[yushang_year][2] for yushang_year in yushang_covered})

    yushang_macro_types = {'event.macro_release', 'event.inflation', 'event.gdp'}
    if yushang_selected('cn', 'macro', yushang_macro_types):
        yushang_nbs_covered = []
        yushang_reasons = []
        if not yushang_offline:
            try:
                yushang_urls = yushang_nbs_urls(yushang_fetch(YUSHANG_NBS, 3600, yushang_deadline))
                for yushang_year in sorted(yushang_years):
                    yushang_url = yushang_urls.get(yushang_year)
                    if not yushang_url:
                        continue
                    try:
                        yushang_events, yushang_bad = yushang_nbs_events(yushang_fetch(yushang_url, 3600, yushang_deadline),
                                                                        yushang_year, yushang_url)
                        yushang_accept(yushang_events)
                        if yushang_bad:
                            yushang_reasons.append(f'{yushang_year} 年有 {yushang_bad} 行未识别')
                        else:
                            yushang_nbs_covered.append(yushang_year)
                    except (RuntimeError, ValueError) as yushang_exc:
                        yushang_reasons.append(f'{yushang_year} 年：{yushang_exc}')
            except (RuntimeError, ValueError) as yushang_exc:
                yushang_reasons.append(str(yushang_exc))
        else:
            yushang_reasons.append('未开启联网')
        yushang_nbs_missing = sorted(yushang_years - set(yushang_nbs_covered))
        yushang_record('cn_macro_nbs', 'ok' if not yushang_nbs_missing else
                       'partial' if yushang_nbs_covered or any(yushang_row['id'].startswith('nbs:') for yushang_row in yushang_items.values()) else 'missing',
                       '；'.join(yushang_reasons) or ('未发布或未找到对应年度日程表' if yushang_nbs_missing else None),
                       covered_years=yushang_nbs_covered, missing_years=yushang_nbs_missing)

    if yushang_selected('global', 'macro', yushang_macro_types | {'event.rate_decision', 'event.employment'}):
        try:
            if yushang_offline:
                raise RuntimeError('未开启联网')
            yushang_events, yushang_sunday, yushang_zone, yushang_bad = yushang_ff(yushang_fetch(YUSHANG_FF, 900, yushang_deadline))
            yushang_saturday = yushang_sunday + timedelta(days=6)
            yushang_week_from = yushang_args['from_at'].astimezone(yushang_zone).date()
            yushang_week_to = yushang_args['to_at'].astimezone(yushang_zone).date()
            yushang_overlap = yushang_week_from <= yushang_saturday and yushang_week_to >= yushang_sunday
            yushang_full = yushang_sunday <= yushang_week_from and yushang_week_to <= yushang_saturday and not yushang_bad
            yushang_accept(yushang_events)
            yushang_record('global_macro', 'ok' if yushang_full else 'partial' if yushang_overlap else 'missing',
                           f'仅提供来源导出的一周；{yushang_bad} 行未识别' if not yushang_full else None,
                           from_date=yushang_sunday.isoformat(), to_date=yushang_saturday.isoformat())
        except (RuntimeError, ValueError) as yushang_exc:
            yushang_record('global_macro', 'missing', str(yushang_exc))

    for yushang_kind in ('equity', 'unlock', 'earnings'):
        if not yushang_selected('cn', yushang_kind, {YUSHANG_REPORTS[yushang_kind][3]}, True, yushang_kind == 'earnings'):
            continue
        try:
            if yushang_offline:
                raise RuntimeError('未开启联网')
            yushang_events, yushang_issues = yushang_eastmoney(yushang_kind, yushang_from, yushang_to, yushang_args['symbols'], yushang_deadline)
            yushang_accept(yushang_events)
            yushang_record('cn_ipo' if yushang_kind == 'equity' else f'cn_{yushang_kind}',
                           'partial' if yushang_issues else 'ok', '；'.join(yushang_issues), raw_event_count=len(yushang_events))
        except (ValueError, RuntimeError) as yushang_exc:
            yushang_record('cn_ipo' if yushang_kind == 'equity' else f'cn_{yushang_kind}', 'missing', str(yushang_exc))

    if yushang_args.get('market') in ('hk', 'us') or not yushang_coverage.keys() - {'local'}:
        yushang_record('requested_scope', 'missing', '所选范围未配置对应的内置来源；本地导入仅为补充')
    elif 'market' not in yushang_args and not any(yushang_key in yushang_args for yushang_key in ('event_type', 'calendar_category')):
        yushang_record('hk_us_market', 'missing', '未接港/美股专门日历；全球宏观来源不等于港/美股覆盖')
    yushang_limit = yushang_args.get('limit', 100)
    yushang_all = list(yushang_items.values())

    def yushang_order(yushang_row):
        return datetime.fromisoformat(yushang_row['scheduled_at']), -yushang_row['importance'], yushang_row['id']

    if yushang_args.get('sort') == 'importance':
        yushang_all.sort(key=lambda yushang_row: (-yushang_row['importance'], yushang_order(yushang_row)))
        yushang_out = sorted(yushang_all[:yushang_limit], key=yushang_order)
    else:
        yushang_out = sorted(yushang_all, key=yushang_order)[:yushang_limit]
    return {'items': yushang_out, 'count': len(yushang_out), 'truncated': len(yushang_all) > yushang_limit,
            'markets_returned': list(dict.fromkeys(yushang_row['market'] for yushang_row in yushang_out)),
            'window': {'from': yushang_args['from_at'].isoformat(), 'to': yushang_args['to_at'].isoformat()},
            'partial': any(yushang_info['status'] != 'ok' for yushang_info in yushang_coverage.values()),
            'coverage': yushang_coverage, **({'cn_holiday': yushang_holiday} if yushang_holiday is not None else {}),
            **({'symbols': yushang_args['symbols']} if yushang_args['symbols'] else {})}

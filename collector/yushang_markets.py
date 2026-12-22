"""On-demand market data for the local collector; no server or worker is started on import."""
from __future__ import annotations

from collections import OrderedDict
from copy import deepcopy
from datetime import date, datetime, time as yushang_clock_time, timedelta, timezone
from decimal import Decimal, InvalidOperation
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
import http.client
import json
import math
import re
import ssl
import threading
import time
from unicodedata import category as yushang_unicode_category
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from yushang_rss import yushang_decode_legacy

# Exact static paths for the HTTP router. Dynamic entity routes are matched separately.
_YUSHANG_POOLS = frozenset({"/v1/astock/zt", "/v1/astock/zb", "/v1/astock/ladder", "/v1/astock/lhb"})
YUSHANG_MARKET_PATHS = _YUSHANG_POOLS | frozenset({
    "/v1/astock/auction", "/v1/quotes", "/v1/stocks/kline", "/v1/company-profile", "/v1/research/reports", "/v1/market/breadth",
})
_YUSHANG_ENTITY = re.compile(r"/v1/entities/([^/]+)/(fundamentals|financials)\Z")
_YUSHANG_CN = timezone(timedelta(hours=8))
_YUSHANG_UTC = timezone.utc
_YUSHANG_QUOTE = "https://qt.gtimg.cn/q="
_YUSHANG_DAY = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get"
_YUSHANG_MIN = "https://ifzq.gtimg.cn/appstock/app/kline/mkline"
_YUSHANG_NAMES = "https://smartbox.gtimg.cn/s3/"
_YUSHANG_PROFILE = "https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax"
_YUSHANG_DC = "https://datacenter-web.eastmoney.com/api/data/v1/get"
_YUSHANG_REPORTS = "https://reportapi.eastmoney.com/report/list"
_YUSHANG_BREADTH = "https://legulegu.com/stockdata/market-activity"
_YUSHANG_INDUSTRY = "https://push2.eastmoney.com/api/qt/clist/get"
_YUSHANG_FIXED_GET = frozenset((
    "https://quote.eastmoney.com/ztb/newstatic/build/detail.js",
    "https://push2ex.eastmoney.com/getTopicZTPool", "https://push2ex.eastmoney.com/getTopicZBPool",
    "https://push2ex.eastmoney.com/getTopicDTPool", _YUSHANG_INDUSTRY,
    "https://push2his.eastmoney.com/api/qt/stock/trends2/get", "https://stock.gtimg.cn/data/index.php",
    _YUSHANG_DAY, _YUSHANG_MIN, _YUSHANG_NAMES, _YUSHANG_DC, _YUSHANG_REPORTS, _YUSHANG_PROFILE, _YUSHANG_BREADTH,
))
_YUSHANG_GAPS = {urlsplit(yushang_url).hostname: 1.0 for yushang_url in _YUSHANG_FIXED_GET | {_YUSHANG_QUOTE}}
_YUSHANG_GAPS[urlsplit(_YUSHANG_PROFILE).hostname] = 2.5
_YUSHANG_HOST_SLOTS = {yushang_host: threading.BoundedSemaphore(1) for yushang_host in _YUSHANG_GAPS}
_YUSHANG_HTTP_SLOTS = threading.BoundedSemaphore(3)
_YUSHANG_ROUTE_SLOTS = threading.BoundedSemaphore(12)
_YUSHANG_HOST_NEXT: dict[str, float] = {}
_YUSHANG_HOST_BLOCKED: dict[str, float] = {}
_YUSHANG_CACHE_LOCK = threading.Lock()
_YUSHANG_CACHE: OrderedDict = OrderedDict()
_YUSHANG_INFLIGHT: dict[tuple, threading.Event] = {}
_YUSHANG_CACHE_MAX = 192
_YUSHANG_BODY_MAX = 2 * 1024 * 1024
_YUSHANG_ROUTE_TIMEOUT = 16.0
_YUSHANG_SOCKET_TIMEOUT = 4.0


class _YushangNoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *yushang_args, **yushang_kwargs):
        return None


def _yushang_now() -> datetime:
    return datetime.now(_YUSHANG_UTC)


def _yushang_iso(yushang_dt: datetime | None) -> str | None:
    return yushang_dt.astimezone(_YUSHANG_UTC).isoformat(timespec="seconds").replace("+00:00", "Z") if yushang_dt else None


def _yushang_remaining(yushang_deadline: float) -> float:
    yushang_left = yushang_deadline - time.monotonic()
    if yushang_left <= 0:
        raise RuntimeError("market request time budget exhausted")
    return yushang_left


def _yushang_retry_after(yushang_header: str | None) -> float:
    if not yushang_header:
        return 60.0
    if re.fullmatch(r"[0-9]{1,12}", yushang_header):
        return max(1.0, float(yushang_header))
    try:
        return max(1.0, (parsedate_to_datetime(yushang_header) - _yushang_now()).total_seconds())
    except (ValueError, TypeError, OverflowError):
        return 60.0


def _yushang_transfer(yushang_url: str, yushang_deadline: float) -> bytes:
    if ("#" in yushang_url or (yushang_url.partition("?")[0] not in _YUSHANG_FIXED_GET and not re.fullmatch(
        re.escape(_YUSHANG_QUOTE) + r"[a-zA-Z0-9.,]+", yushang_url
    ))):
        raise RuntimeError("market upstream address is not allowlisted")
    yushang_host = urlsplit(yushang_url).hostname
    yushang_gate = _YUSHANG_HOST_SLOTS[yushang_host]
    if not yushang_gate.acquire(timeout=_yushang_remaining(yushang_deadline)):
        raise RuntimeError("market upstream queue timeout")
    try:
        for yushang_attempt in range(2):
            if _YUSHANG_HOST_BLOCKED.get(yushang_host, 0) > time.monotonic():
                raise RuntimeError(f"{yushang_host}: upstream cooldown")
            yushang_wait = _YUSHANG_HOST_NEXT.get(yushang_host, 0) - time.monotonic()
            if yushang_wait > 0:
                if yushang_wait >= _yushang_remaining(yushang_deadline):
                    raise RuntimeError("market upstream pacing timeout")
                time.sleep(yushang_wait)
            if not _YUSHANG_HTTP_SLOTS.acquire(timeout=_yushang_remaining(yushang_deadline)):
                raise RuntimeError("market upstream concurrency timeout")
            try:
                _YUSHANG_HOST_NEXT[yushang_host] = time.monotonic() + _YUSHANG_GAPS[yushang_host]
                yushang_opener = build_opener(ProxyHandler({}), _YushangNoRedirect())
                yushang_request = Request(yushang_url, headers={
                    "User-Agent": "Antitone-Selfhosted/0.11 (local on-demand)",
                    "Accept": "application/json, text/plain, */*;q=0.1", "Accept-Encoding": "identity",
                })
                with yushang_opener.open(yushang_request, timeout=min(
                    _YUSHANG_SOCKET_TIMEOUT, _yushang_remaining(yushang_deadline)
                )) as yushang_response:
                    if yushang_response.status != 200:
                        raise RuntimeError(f"{yushang_host}: HTTP {yushang_response.status}")
                    yushang_body = bytearray()
                    while True:
                        _yushang_remaining(yushang_deadline)
                        yushang_chunk = yushang_response.read1(min(65536, _YUSHANG_BODY_MAX + 1 - len(yushang_body)))
                        if not yushang_chunk:
                            if yushang_response.length not in (None, 0):
                                raise http.client.IncompleteRead(bytes(yushang_body), yushang_response.length)
                            return bytes(yushang_body)
                        yushang_body.extend(yushang_chunk)
                        if len(yushang_body) > _YUSHANG_BODY_MAX:
                            raise RuntimeError(f"{yushang_host}: response too large")
            except HTTPError as yushang_exc:
                with yushang_exc:
                    if yushang_exc.code in (401, 403, 429) or yushang_exc.headers.get("Retry-After"):
                        _YUSHANG_HOST_BLOCKED[yushang_host] = time.monotonic() + _yushang_retry_after(
                            yushang_exc.headers.get("Retry-After"))
                        raise RuntimeError(f"{yushang_host}: HTTP {yushang_exc.code}") from yushang_exc
                    if yushang_attempt or yushang_exc.code not in (408, 500, 502, 503, 504):
                        raise RuntimeError(f"{yushang_host}: HTTP {yushang_exc.code}") from yushang_exc
            except (OSError, http.client.HTTPException) as yushang_exc:
                yushang_reason = yushang_exc.reason if isinstance(yushang_exc, URLError) else yushang_exc
                if yushang_attempt or isinstance(yushang_reason, ssl.SSLCertVerificationError):
                    raise RuntimeError(f"{yushang_host}: {type(yushang_reason).__name__}") from yushang_exc
            finally:
                _YUSHANG_HTTP_SLOTS.release()
    finally:
        yushang_gate.release()


def _yushang_url(yushang_base: str, yushang_params: dict) -> str:
    return yushang_base + "?" + urlencode(yushang_params)


def _yushang_json(yushang_url_value: str, yushang_deadline: float) -> dict:
    try:
        yushang_obj = json.loads(_yushang_transfer(yushang_url_value, yushang_deadline))
    except (ValueError, RecursionError) as yushang_exc:
        raise RuntimeError("market upstream returned invalid JSON") from yushang_exc
    if not isinstance(yushang_obj, dict):
        raise RuntimeError("market upstream returned an unexpected JSON type")
    return yushang_obj


def _yushang_cached(yushang_key: tuple, yushang_ttl: float, yushang_deadline: float, yushang_load):
    """Only cache verified results. Concurrent identical misses share the same attempt."""
    with _YUSHANG_CACHE_LOCK:
        yushang_hit = _YUSHANG_CACHE.get(yushang_key)
        if yushang_hit is not None and yushang_hit[0] > time.monotonic():
            _YUSHANG_CACHE.move_to_end(yushang_key)
            return deepcopy(yushang_hit[1])
        yushang_event = _YUSHANG_INFLIGHT.get(yushang_key)
        yushang_leader = yushang_event is None
        if yushang_leader:
            yushang_event = _YUSHANG_INFLIGHT[yushang_key] = threading.Event()
    if not yushang_leader:
        if not yushang_event.wait(_yushang_remaining(yushang_deadline)):
            raise RuntimeError("market cache refresh timeout")
        with _YUSHANG_CACHE_LOCK:
            yushang_hit = _YUSHANG_CACHE.get(yushang_key)
            if yushang_hit is not None and yushang_hit[0] > time.monotonic():
                return deepcopy(yushang_hit[1])
        raise RuntimeError("shared market refresh failed")
    try:
        yushang_data = yushang_load()
        with _YUSHANG_CACHE_LOCK:
            _YUSHANG_CACHE[yushang_key] = (time.monotonic() + yushang_ttl, yushang_data)
            _YUSHANG_CACHE.move_to_end(yushang_key)
            while len(_YUSHANG_CACHE) > _YUSHANG_CACHE_MAX:
                _YUSHANG_CACHE.popitem(last=False)
        return deepcopy(yushang_data)
    finally:
        with _YUSHANG_CACHE_LOCK:
            _YUSHANG_INFLIGHT.pop(yushang_key)
            yushang_event.set()


def _yushang_params(yushang_query: str, yushang_allowed: set[str]) -> dict[str, str]:
    if not isinstance(yushang_query, str) or len(yushang_query) > 4096 or re.search(r"%(?![0-9a-fA-F]{2})", yushang_query):
        raise ValueError("invalid market query string")
    if yushang_query == "":  # Python 3.10 strict_parsing treats this as an empty field.
        return {}
    try:
        yushang_pairs = parse_qsl(yushang_query, keep_blank_values=True, strict_parsing=True,
                                  encoding="utf-8", errors="strict", max_num_fields=8)
    except (ValueError, UnicodeError) as yushang_exc:
        raise ValueError("invalid market query string") from yushang_exc
    yushang_result: dict[str, str] = {}
    for yushang_key, yushang_val in yushang_pairs:
        if yushang_key not in yushang_allowed or yushang_key in yushang_result or not yushang_val.strip():
            raise ValueError("unknown, duplicate or empty market parameter")
        yushang_result[yushang_key] = yushang_val.strip()
    return yushang_result


def _yushang_int(yushang_val: str, yushang_max: int) -> int:
    if not re.fullmatch(r"[0-9]{1,4}", yushang_val) or not 1 <= int(yushang_val) <= yushang_max:
        raise ValueError(f"expected integer between 1 and {yushang_max}")
    return int(yushang_val)


def _yushang_equity_market(yushang_code: str) -> str | None:
    if yushang_code.startswith(("600", "601", "603", "605", "688", "689")):
        return "sh"
    if yushang_code.startswith(("000", "001", "002", "003", "300", "301")):
        return "sz"
    if yushang_code.startswith(("4", "8", "920")):
        return "bj"
    return None


def _yushang_symbol(yushang_val: str, *, yushang_equity: bool = False, yushang_foreign: bool = False) -> str:
    yushang_code = yushang_val.strip().lower()
    if len(yushang_code) > 16:
        raise ValueError("market symbol too long")
    yushang_match = re.fullmatch(r"(?:(sh|sz|bj))?([0-9]{6})(?:\.(sh|ss|sz|bj))?", yushang_code)
    if yushang_match:
        yushang_pre, yushang_num, yushang_suf = yushang_match.groups()
        if not (yushang_pre and yushang_suf):
            yushang_expected = _yushang_equity_market(yushang_num)
            yushang_ex = yushang_pre or ("sh" if yushang_suf == "ss" else yushang_suf) or yushang_expected
            if not yushang_ex and not yushang_equity:
                yushang_ex = ("sz" if yushang_num.startswith(("1", "399")) else
                              "sh" if yushang_num.startswith("5") else None)
            if yushang_ex and (yushang_ex == yushang_expected or (not yushang_equity and (
                (yushang_ex == "sh" and yushang_num.startswith(("000", "5"))) or
                (yushang_ex == "sz" and yushang_num.startswith(("399", "1")))
            ))):
                return yushang_ex + yushang_num
    elif yushang_foreign:
        yushang_match = re.fullmatch(r"(?:hk)?([0-9]{4,5})(?:\.hk)?", yushang_code)
        if yushang_match:
            return "hk" + yushang_match[1].zfill(5)
        if yushang_code in ("hkhsi", "hkhstech", "hkhscei"):
            return "hk" + yushang_code[2:].upper()
        yushang_match = re.fullmatch(r"us([a-z]{1,6}(?:\.[a-z])?)", yushang_code)
        if yushang_match:
            return "us" + yushang_match[1].upper()
    raise ValueError("invalid or unsupported symbol (use exchange-qualified code for indices)")


def _yushang_symbols(yushang_val: str, yushang_max: int, *, yushang_foreign: bool = False) -> dict[str, str]:
    yushang_parts = [yushang_part.strip() for yushang_part in yushang_val.split(",")]
    if len(yushang_parts) > yushang_max:
        raise ValueError(f"at most {yushang_max} symbols per request")
    return {yushang_part: _yushang_symbol(yushang_part, yushang_foreign=yushang_foreign) for yushang_part in yushang_parts}


def _yushang_number(yushang_value) -> float | None:
    if isinstance(yushang_value, bool) or not isinstance(yushang_value, (int, float, str)):
        return None
    try:
        yushang_out = float(yushang_value)
    except (ValueError, OverflowError):
        return None
    return yushang_out if math.isfinite(yushang_out) else None


def _yushang_scale(yushang_value, yushang_scale_by=1.0) -> float | None:
    yushang_num = _yushang_number(yushang_value)
    if yushang_num is None:
        return None
    return _yushang_number(yushang_num * yushang_scale_by)


def _yushang_text(yushang_value, yushang_limit=300) -> str | None:
    return (yushang_value.strip()[:yushang_limit] or None) if isinstance(yushang_value, str) else None


def _yushang_plain_market_name(yushang_value) -> str | None:
    if (not isinstance(yushang_value, str) or len(yushang_value) > 80
            or any(yushang_unicode_category(yushang_char).startswith("C") for yushang_char in yushang_value)
            or any(yushang_part in yushang_value for yushang_part in ("<", ">", "://"))):
        return None
    return yushang_value.strip() or None


def _yushang_date(yushang_value) -> str | None:
    if not isinstance(yushang_value, str) or not re.match(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:$|[T ])", yushang_value):
        return None
    try:
        return date.fromisoformat(yushang_value[:10]).isoformat()
    except ValueError:
        return None


def _yushang_cn_session(yushang_at: datetime) -> int:
    yushang_local = yushang_at.astimezone(_YUSHANG_CN)
    if yushang_local.weekday() >= 5:
        return 0
    yushang_hm = yushang_local.time()
    if yushang_clock_time(9, 30) <= yushang_hm <= yushang_clock_time(11, 30):
        return 1
    if yushang_clock_time(13) <= yushang_hm <= yushang_clock_time(15):
        return 2
    return 0


def _yushang_fresh(yushang_content: datetime | None, yushang_now: datetime, yushang_age: int) -> bool:
    if not yushang_content or not (0 <= (yushang_now - yushang_content).total_seconds() <= yushang_age):
        return False
    return bool(_yushang_cn_session(yushang_now) and _yushang_cn_session(yushang_content) == _yushang_cn_session(yushang_now))


def _yushang_quote_time(yushang_raw: str, yushang_sym: str) -> datetime | None:
    try:
        if yushang_sym.startswith("us"):
            yushang_clock = datetime.strptime(yushang_raw, "%Y-%m-%d %H:%M:%S")
            yushang_tz = ZoneInfo("America/New_York")
            # A repeated or nonexistent DST hour cannot be assigned an unambiguous instant.
            if yushang_clock.replace(tzinfo=yushang_tz, fold=0).utcoffset() != yushang_clock.replace(tzinfo=yushang_tz, fold=1).utcoffset():
                return None
            return yushang_clock.replace(tzinfo=yushang_tz)
        if yushang_sym.startswith("hk"):
            return datetime.strptime(yushang_raw, "%Y/%m/%d %H:%M:%S").replace(tzinfo=_YUSHANG_CN)
        if re.fullmatch(r"[0-9]{14}", yushang_raw):
            return datetime.strptime(yushang_raw, "%Y%m%d%H%M%S").replace(tzinfo=_YUSHANG_CN)
    except (ValueError, ZoneInfoNotFoundError):
        pass
    return None


def _yushang_close_quote_amount(yushang_parts: list[str]) -> int | None:
    # Tencent field 35 is price/volume/amount (yuan); field 37 is rounded in 万元.
    # Cross-check wire price, volume and scale rather than promoting field 37 to exact yuan.
    if len(yushang_parts) <= 37:
        return None
    yushang_triplet = yushang_parts[35].split("/")
    if len(yushang_triplet) != 3 or not all(re.fullmatch(r"[0-9]{1,16}(?:\.[0-9]{1,4})?", yushang_val)
            for yushang_val in [*yushang_triplet, yushang_parts[3], yushang_parts[36], yushang_parts[37]]):
        return None
    yushang_price, yushang_volume_value, yushang_amount = map(Decimal, yushang_triplet)
    if (yushang_price != Decimal(yushang_parts[3]) or yushang_volume_value != Decimal(yushang_parts[36])
            or abs(yushang_amount / 10_000 - Decimal(yushang_parts[37])) > Decimal("0.5")
            or not 0 < yushang_amount < 10**15 or yushang_amount != yushang_amount.to_integral_value()):
        return None
    return int(yushang_amount)


def _yushang_a_quote_limits(yushang_parts: list[str], yushang_sym: str) -> dict[str, float]:
    # Tencent ticker wire: [47] up, [48] down; the 88-field CNY Shanghai/Shenzhen
    # layout was cross-checked against same-date Eastmoney up/down/broken pools.
    # A shape mismatch (old schema/new layout), missing leg or inconsistent value
    # leaves the entire pair absent, without affecting the base quote.
    if (len(yushang_parts) < 83 or yushang_parts[82] != "CNY"
            or yushang_parts[0] != {"sh": "1", "sz": "51"}.get(yushang_sym[:2])
            or re.match(r"^(?:N|C)[\u3400-\u9fff]", yushang_parts[1].strip())
            or not re.fullmatch(r"[0-9]{1,16}", yushang_parts[6]) or int(yushang_parts[6]) == 0):
        return {}
    yushang_prices = [yushang_parts[yushang_i] for yushang_i in (3, 4, 5, 33, 34, 47, 48)]
    if not all(re.fullmatch(r"[0-9]{1,7}(?:\.[0-9]{1,2})?", yushang_price)
               for yushang_price in yushang_prices):
        return {}
    yushang_px, yushang_prev, yushang_open, yushang_high, yushang_low, yushang_up, yushang_down = (
        int(Decimal(yushang_price) * 100) for yushang_price in yushang_prices
    )
    if not (0 < yushang_down < yushang_prev < yushang_up
            and yushang_down <= yushang_low <= min(yushang_px, yushang_open)
            <= max(yushang_px, yushang_open) <= yushang_high <= yushang_up):
        return {}
    # The tick-rounded symmetric range is only a structural cross-check. Never
    # derive either limit from percentages. Reject an asymmetric range or a band
    # greater than the checked maximum of 20% (one tick of cent rounding allowed).
    if (abs(yushang_up + yushang_down - 2 * yushang_prev) > 1
            or (yushang_up - yushang_down) * 5 > 2 * yushang_prev + 5):
        return {}
    return {"limit_up": yushang_up / 100, "limit_down": yushang_down / 100}


def _yushang_quotes(yushang_symbols_value: tuple[str, ...], yushang_deadline: float, *, yushang_close=False) -> dict:
    def yushang_load():
        try:
            yushang_payload = yushang_decode_legacy(
                _yushang_transfer(_YUSHANG_QUOTE + ",".join(yushang_symbols_value), yushang_deadline), "gb18030")
        except (ValueError, LookupError, ImportError) as yushang_exc:
            raise RuntimeError("Tencent quote encoding error") from yushang_exc
        yushang_received = _yushang_now()
        yushang_results = {}
        yushang_map = {yushang_s.lower(): yushang_s for yushang_s in yushang_symbols_value}
        yushang_seen = set()
        for yushang_line in yushang_payload.splitlines():
            yushang_m = re.fullmatch(r'v_([a-z0-9.]+)="([^"\r\n]*)";?', yushang_line.strip(), re.IGNORECASE | re.ASCII)
            if not yushang_m:
                continue
            yushang_sym = yushang_map.get(yushang_m[1].lower())
            yushang_parts = yushang_m[2].split("~")
            if not yushang_sym:
                continue
            yushang_duplicate = yushang_sym in yushang_seen
            if yushang_duplicate and yushang_close:
                yushang_results.pop(yushang_sym, None)
                continue
            if yushang_duplicate and yushang_sym in yushang_results:
                for yushang_limit_key in ("limit_up", "limit_down"):
                    yushang_results[yushang_sym][0].pop(yushang_limit_key, None)
            yushang_seen.add(yushang_sym)
            if len(yushang_parts) < 35:
                continue
            yushang_is_us = yushang_sym.startswith("us")
            yushang_is_hk = yushang_sym.startswith("hk")
            yushang_inner = yushang_parts[2].lstrip(".").split(".", 1)[0].upper()
            yushang_px = _yushang_number(yushang_parts[3])
            if yushang_inner != yushang_sym[2:].upper() or not yushang_px or yushang_px <= 0 or not yushang_parts[1].strip():
                continue
            yushang_stamp = _yushang_quote_time(yushang_parts[30], yushang_sym)
            if yushang_stamp and yushang_stamp > yushang_received:
                yushang_stamp = None
            yushang_cn = not (yushang_is_us or yushang_is_hk)
            yushang_is_stock = yushang_cn and _yushang_equity_market(yushang_sym[2:]) == yushang_sym[:2]
            yushang_prev = _yushang_number(yushang_parts[4])
            yushang_results[yushang_sym] = ({
                "symbol": yushang_sym, "name": _yushang_text(yushang_parts[1]), "price": yushang_px,
                "currency": "USD" if yushang_is_us else "HKD" if yushang_is_hk else "CNY",
                "prev_close": yushang_prev if yushang_prev and yushang_prev > 0 else None,
                "open": _yushang_number(yushang_parts[5]), "high": _yushang_number(yushang_parts[33]),
                "low": _yushang_number(yushang_parts[34]), "change_percent": _yushang_number(yushang_parts[32]),
                "total_shares": _yushang_number(yushang_parts[73]) if yushang_is_stock and len(yushang_parts) > 73 else None,
                "float_shares": _yushang_number(yushang_parts[72]) if yushang_is_stock and len(yushang_parts) > 72 else None,
                "source": "tencent_quote", "price_basis": "source_snapshot", "quote_time": _yushang_iso(yushang_stamp),
                "updated_at": _yushang_iso(yushang_received),
            }, yushang_stamp)
            if yushang_close and yushang_sym in ("sh000001", "sz399106"):
                yushang_results[yushang_sym][0]["amount"] = _yushang_close_quote_amount(yushang_parts)
            elif not yushang_close and not yushang_duplicate and yushang_is_stock and yushang_sym.startswith(("sh", "sz")):
                yushang_results[yushang_sym][0].update(_yushang_a_quote_limits(yushang_parts, yushang_sym))
        if not yushang_results:
            raise RuntimeError("Tencent returned no valid requested quote")
        return yushang_results

    yushang_raw = _yushang_cached(("close-quote" if yushang_close else "quote", yushang_symbols_value),
                                 10.0, yushang_deadline, yushang_load)
    yushang_now = _yushang_now()
    yushang_out = {}
    for yushang_sym, (yushang_row, yushang_stamp) in yushang_raw.items():
        yushang_row["stale"] = yushang_sym.startswith(("hk", "us")) or not _yushang_fresh(yushang_stamp, yushang_now, 120)
        if (yushang_row["stale"] or yushang_stamp.astimezone(_YUSHANG_CN).date() != yushang_now.astimezone(_YUSHANG_CN).date()):
            # Apply at response time, including a cache hit. Leave quote_time and
            # the existing snapshot/provenance contract untouched.
            for yushang_limit_key in ("limit_up", "limit_down"):
                yushang_row.pop(yushang_limit_key, None)
        yushang_out[yushang_sym] = yushang_row
    return yushang_out


def _yushang_board_quote(yushang_input: dict, yushang_deadline: float) -> dict:
    yushang_rows = _yushang_quotes(tuple(sorted(set(yushang_input.values()))), yushang_deadline)
    yushang_missing = list(dict.fromkeys(yushang_sym for yushang_sym in yushang_input.values() if yushang_sym not in yushang_rows))
    yushang_ordered = [yushang_rows[yushang_sym] for yushang_sym in dict.fromkeys(yushang_input.values()) if yushang_sym in yushang_rows]
    return {"quotes": yushang_ordered, "missing": yushang_missing,
            "quote_time": max((r["quote_time"] for r in yushang_ordered if r["quote_time"]), default=None),
            "updated_at": max(r["updated_at"] for r in yushang_ordered),
            "stale": bool(yushang_missing or any(r["stale"] for r in yushang_ordered))}


def _yushang_volume(yushang_raw) -> int | None:
    # Tencent A-share Kline unit is lots; avoid float round-off when converting to shares.
    try:
        yushang_num = Decimal(str(yushang_raw))
        if not yushang_num.is_finite() or not 0 <= yushang_num <= 10**14:
            return None
        yushang_shares = yushang_num * 100
        return int(yushang_shares) if yushang_shares == yushang_shares.to_integral_value() else None
    except (InvalidOperation, ValueError):
        return None


def _yushang_bars(yushang_input: dict, yushang_period: str, yushang_count: int, yushang_deadline: float) -> dict:
    yushang_daily = yushang_period == "1d"
    yushang_tag = "qfqday" if yushang_daily else "m" + yushang_period[0]

    def yushang_series(yushang_sym: str):
        yushang_url_value = _yushang_url(_YUSHANG_DAY if yushang_daily else _YUSHANG_MIN, {
            "param": (f"{yushang_sym},day,,,{yushang_count},qfq" if yushang_daily
                      else f"{yushang_sym},{yushang_tag},,{yushang_count}"),
        })
        yushang_payload = _yushang_json(yushang_url_value, yushang_deadline)
        yushang_data = yushang_payload.get("data")
        yushang_node = yushang_data.get(yushang_sym) if isinstance(yushang_data, dict) else None
        if yushang_payload.get("code") != 0 or not isinstance(yushang_node, dict):
            raise RuntimeError("Tencent K-line response missing requested symbol")
        yushang_adjust = "qfq" if yushang_daily else "none"
        yushang_raw = yushang_node.get(yushang_tag)
        if yushang_daily and not yushang_raw:
            yushang_raw, yushang_adjust = yushang_node.get("day"), "none"
        if not isinstance(yushang_raw, list) or not yushang_raw:
            raise RuntimeError("Tencent returned no data for requested K-line period")
        yushang_received = _yushang_now()
        yushang_local = yushang_received.astimezone(_YUSHANG_CN)
        yushang_today = yushang_local.date().isoformat()
        yushang_parsed = {}
        for yushang_row in yushang_raw:
            if not isinstance(yushang_row, list) or len(yushang_row) < 6:
                raise RuntimeError("invalid upstream K-line row")
            yushang_ts = None
            yushang_stamp = None
            if yushang_daily:
                yushang_ts = _yushang_date(yushang_row[0])
                if yushang_ts and (yushang_ts > yushang_today or (yushang_ts == yushang_today and (
                    yushang_local.weekday() >= 5 or yushang_local.time() < yushang_clock_time(9, 30)
                ))):
                    continue
            elif isinstance(yushang_row[0], str) and re.fullmatch(r"[0-9]{12}", yushang_row[0]):
                try:
                    yushang_stamp = datetime.strptime(yushang_row[0], "%Y%m%d%H%M").replace(tzinfo=_YUSHANG_CN)
                except ValueError:
                    pass
                if yushang_stamp and yushang_stamp > yushang_received:
                    continue  # no future / still-forming minute bucket
                yushang_ts = yushang_stamp.isoformat(timespec="seconds") if yushang_stamp and _yushang_cn_session(yushang_stamp) else None
            yushang_o, yushang_c, yushang_h, yushang_l = map(_yushang_number, yushang_row[1:5])
            if (not yushang_ts or None in (yushang_o, yushang_c, yushang_h, yushang_l)
                    or not 0 < yushang_l <= min(yushang_o, yushang_c) <= max(yushang_o, yushang_c) <= yushang_h):
                raise RuntimeError("invalid upstream K-line timestamp or OHLC")
            yushang_bar = {"ts": yushang_ts, "open": yushang_o, "close": yushang_c, "high": yushang_h, "low": yushang_l,
                           "volume": _yushang_volume(yushang_row[5]), "amount": None}
            if yushang_ts in yushang_parsed and yushang_parsed[yushang_ts][0] != yushang_bar:
                raise RuntimeError("conflicting upstream K-line bars")
            yushang_parsed[yushang_ts] = (yushang_bar, yushang_stamp)
        yushang_series_rows = [yushang_parsed[yushang_ts] for yushang_ts in sorted(yushang_parsed)[-yushang_count:]]
        if not yushang_series_rows:
            raise RuntimeError("Tencent returned no valid K-line bars")
        yushang_last, yushang_stamp = yushang_series_rows[-1]
        return {"symbol": yushang_sym, "period": yushang_period, "days": yushang_count, "adjustment": yushang_adjust,
                "bars": [r[0] for r in yushang_series_rows], "as_of": yushang_last["ts"],
                "last_bar_date": yushang_last["ts"][:10], "quote_time": _yushang_iso(yushang_stamp),
                "updated_at": _yushang_iso(yushang_received), "source": "tencent_kline",
                **({"last_bar_may_be_incomplete": (yushang_last["ts"] == yushang_today
                    and yushang_local.time() < yushang_clock_time(15, 5))} if yushang_daily else {})}, yushang_stamp

    yushang_results = {}
    yushang_errors = {}
    for yushang_sym in dict.fromkeys(yushang_input.values()):
        try:
            yushang_results[yushang_sym] = _yushang_cached(("bars", yushang_sym, yushang_period, yushang_count),
                                                          120.0 if yushang_daily else 20.0, yushang_deadline,
                                                          lambda: yushang_series(yushang_sym))
        except RuntimeError as yushang_exc:
            yushang_errors[yushang_sym] = str(yushang_exc)
    if not yushang_results:
        raise RuntimeError("K-line unavailable: " + next(iter(yushang_errors.values())))
    yushang_now = _yushang_now()
    yushang_local = yushang_now.astimezone(_YUSHANG_CN)
    yushang_now_day = yushang_local.date().isoformat()
    for yushang_row, yushang_stamp in yushang_results.values():
        if yushang_daily:
            yushang_row["stale"] = (yushang_row["last_bar_date"] != yushang_now_day or
                                    (yushang_row["last_bar_may_be_incomplete"] and yushang_local.time() >= yushang_clock_time(15, 5)))
        else:
            yushang_row["stale"] = not _yushang_fresh(yushang_stamp, yushang_now, 120 if yushang_period == "1m" else 420)
    yushang_valid = [r[0] for r in yushang_results.values()]
    yushang_as_of = max(r["as_of"] for r in yushang_valid)
    yushang_map = {yushang_raw: (yushang_results[yushang_sym][0] if yushang_sym in yushang_results else {
        "symbol": yushang_sym, "period": yushang_period, "days": yushang_count, "bars": [],
        "quote_time": None, "updated_at": None, "as_of": None, "stale": True,
        "error": yushang_errors[yushang_sym],
    }) for yushang_raw, yushang_sym in yushang_input.items()}
    return {"period": yushang_period, "days": yushang_count, "bars": yushang_map, "as_of": yushang_as_of,
            "data_as_of": yushang_as_of, "latest_bar_date": yushang_as_of[:10],
            "fetched_at": max(r["updated_at"] for r in yushang_valid), "updated_at": max(r["updated_at"] for r in yushang_valid),
            "quote_time": max((r["quote_time"] for r in yushang_valid if r["quote_time"]), default=None),
            "stale": bool(yushang_errors or any(r["stale"] for r in yushang_valid))}


def _yushang_metadata(yushang_at: datetime, yushang_source: str) -> dict:
    return {"source": yushang_source, "quote_time": None, "updated_at": _yushang_iso(yushang_at), "stale": False}


def _yushang_secu(yushang_sym: str) -> str:
    return yushang_sym[2:] + "." + yushang_sym[:2].upper()


def _yushang_resolve_name(yushang_name: str, yushang_deadline: float) -> str:
    if not re.fullmatch(r"[\w·（）() .\-]{1,32}", yushang_name) or not any(c.isalnum() for c in yushang_name):
        raise ValueError("invalid company name")

    def yushang_load():
        try:
            yushang_body = yushang_decode_legacy(
                _yushang_transfer(_yushang_url(_YUSHANG_NAMES, {"q": yushang_name, "t": "all"}), yushang_deadline),
                "gb18030").strip()
            yushang_m = re.fullmatch(r'v_hint=("[^"\r\n]*");?', yushang_body)
            yushang_raw = json.loads(yushang_m[1]) if yushang_m else ""
        except (ValueError, LookupError, ImportError) as yushang_exc:
            raise RuntimeError("Tencent company lookup malformed") from yushang_exc
        yushang_matches = set()
        for yushang_result in yushang_raw.split("^"):
            yushang_parts = yushang_result.split("~")
            if len(yushang_parts) > 2 and yushang_parts[2].casefold() == yushang_name.casefold():
                try:
                    yushang_matches.add(_yushang_symbol(yushang_parts[0] + yushang_parts[1], yushang_equity=True))
                except ValueError:
                    continue
        if len(yushang_matches) != 1:
            raise RuntimeError("no unique exact A-share company name; use ticker")
        return next(iter(yushang_matches))

    return _yushang_cached(("name", yushang_name), 3600, yushang_deadline, yushang_load)


def _yushang_profile(yushang_sym: str, yushang_deadline: float) -> dict:
    def yushang_load():
        yushang_data = _yushang_json(_yushang_url(_YUSHANG_PROFILE, {"code": yushang_sym.upper()}), yushang_deadline)
        yushang_secu = _yushang_secu(yushang_sym)

        def yushang_match(yushang_key):
            yushang_list = yushang_data.get(yushang_key)
            return next((r for r in yushang_list if isinstance(r, dict) and r.get("SECUCODE") == yushang_secu), {}) if isinstance(yushang_list, list) else {}

        yushang_jb, yushang_fx = yushang_match("jbzl"), yushang_match("fxxg")
        if not yushang_jb or not _yushang_text(yushang_jb.get("SECURITY_NAME_ABBR")):
            raise RuntimeError("Eastmoney company profile unavailable for requested ticker")
        yushang_fields = {"name": "SECURITY_NAME_ABBR", "org_name": "ORG_NAME", "industry_em": "EM2016",
                         "industry_csrc": "INDUSTRYCSRC1", "profile": "ORG_PROFILE", "business_scope": "BUSINESS_SCOPE",
                         "chairman": "CHAIRMAN", "website": "ORG_WEB"}
        yushang_out = {k: _yushang_text(yushang_jb.get(v), 4000) for k, v in yushang_fields.items()}
        yushang_emp = _yushang_number(yushang_jb.get("EMP_NUM"))
        return {**yushang_out, "symbol": yushang_sym[2:], "secucode": yushang_secu, "exchange": yushang_sym[:2].upper(),
                "founded_date": _yushang_date(yushang_fx.get("FOUND_DATE")), "listing_date": _yushang_date(yushang_fx.get("LISTING_DATE")),
                "employee_num": int(yushang_emp) if yushang_emp and yushang_emp > 0 and yushang_emp.is_integer() else None,
                **_yushang_metadata(_yushang_now(), "eastmoney_f10")}

    return _yushang_cached(("profile", yushang_sym), 86400, yushang_deadline, yushang_load)


_YUSHANG_PERIOD_FIELDS = {
    "revenue": "TOTALOPERATEREVE", "revenue_yoy": "TOTALOPERATEREVETZ", "net_profit": "PARENTNETPROFIT",
    "net_profit_yoy": "PARENTNETPROFITTZ", "deduct_profit": "KCFJCXSYJLR", "deduct_profit_yoy": "KCFJCXSYJLRTZ",
    "gross_margin": "XSMLL", "net_margin": "XSJLL", "roe": "ROEJQ", "roe_deduct": "ROEKCJQ", "eps": "EPSJB",
    "bps": "BPS", "debt_ratio": "ZCFZL", "inventory_days": "CHZZTS", "receivable_days": "YSZKZZTS",
}
_YUSHANG_PERIOD_ENDS = {"一季报": "03-31", "中报": "06-30", "三季报": "09-30", "年报": "12-31"}
_YUSHANG_TABLES = {
    "main": ("RPT_F10_FINANCE_MAINFINADATA", "SECUCODE", "REPORT_DATE", 16,
             "SECUCODE,SECURITY_NAME_ABBR,REPORT_DATE,REPORT_TYPE,NOTICE_DATE,JYXJLYYSR," + ",".join(_YUSHANG_PERIOD_FIELDS.values())),
    "mix": ("RPT_F10_FN_MAINOP", "SECUCODE", "REPORT_DATE", 120,
            "SECUCODE,REPORT_DATE,REPORT_NAME,MAINOP_TYPE,ITEM_NAME,MAIN_BUSINESS_INCOME,MBI_RATIO,GROSS_RPOFIT_RATIO"),
    "unlocks": ("RPT_LIFT_STAGE", "SECURITY_CODE", "FREE_DATE", 30,
                "SECURITY_CODE,FREE_DATE,CURRENT_FREE_SHARES,TOTAL_RATIO,FREE_SHARES_TYPE,BATCH_HOLDER_NUM"),
    "dividends": ("RPT_SHAREBONUS_DET", "SECUCODE", "REPORT_DATE", 4,
                  "SECUCODE,REPORT_DATE,IMPL_PLAN_PROFILE,PRETAX_BONUS_RMB,ASSIGN_PROGRESS,PLAN_NOTICE_DATE,EX_DIVIDEND_DATE"),
}


def _yushang_dc(yushang_kind: str, yushang_sym: str, yushang_deadline: float) -> tuple[list, datetime]:
    def yushang_load():
        yushang_table, yushang_field, yushang_sort, yushang_size, yushang_columns = _YUSHANG_TABLES[yushang_kind]
        yushang_val = yushang_sym[2:] if yushang_field == "SECURITY_CODE" else _yushang_secu(yushang_sym)
        yushang_url_value = _yushang_url(_YUSHANG_DC, {
            "reportName": yushang_table, "columns": yushang_columns, "filter": f'({yushang_field}="{yushang_val}")',
            "pageNumber": 1, "pageSize": yushang_size, "sortTypes": -1, "sortColumns": yushang_sort,
            "source": "HSF10", "client": "PC",
        })
        yushang_data = _yushang_json(yushang_url_value, yushang_deadline)
        yushang_received = _yushang_now()
        yushang_result = yushang_data.get("result")
        if (yushang_kind != "main" and yushang_data.get("code") == 9201
                and yushang_data.get("message") == "返回数据为空" and yushang_result is None):
            return [], yushang_received
        yushang_rows = yushang_result.get("data") if isinstance(yushang_result, dict) else None
        if yushang_data.get("success") is not True or not isinstance(yushang_rows, list):
            raise RuntimeError(f"Eastmoney {yushang_kind}: data unavailable")
        if any(not isinstance(r, dict) or str(r.get(yushang_field)) != yushang_val for r in yushang_rows):
            raise RuntimeError(f"Eastmoney {yushang_kind}: unexpected instrument in result")
        if yushang_kind == "main":
            yushang_rows = _yushang_periods(yushang_rows, yushang_received)
            if not yushang_rows:
                raise RuntimeError("Eastmoney returned no verifiable financial periods")
        return yushang_rows[:yushang_size], yushang_received

    return _yushang_cached(("dc", yushang_kind, yushang_sym), 900, yushang_deadline, yushang_load)


def _yushang_periods(yushang_raw: list, yushang_received: datetime) -> list:
    yushang_today = yushang_received.astimezone(_YUSHANG_CN).date().isoformat()
    yushang_by_end = {}
    for yushang_r in yushang_raw:
        yushang_end = _yushang_date(yushang_r.get("REPORT_DATE"))
        yushang_notice = _yushang_date(yushang_r.get("NOTICE_DATE"))
        yushang_type = yushang_r.get("REPORT_TYPE")
        if (not yushang_end or yushang_end > yushang_today or (yushang_notice and yushang_notice > yushang_today)
                or not isinstance(yushang_type, str) or _YUSHANG_PERIOD_ENDS.get(yushang_type) != yushang_end[5:]):
            continue
        yushang_row = {k: _yushang_number(yushang_r.get(v)) for k, v in _YUSHANG_PERIOD_FIELDS.items()}
        if yushang_row["revenue"] is None and yushang_row["net_profit"] is None:
            continue
        yushang_row.update(period_end=yushang_end, report_type=yushang_type, notice_date=yushang_notice,
                           period=yushang_end[:4] + {"三季报": "前三季"}.get(yushang_type, yushang_type),
                           ocf_to_revenue=_yushang_scale(yushang_r.get("JYXJLYYSR"), 100),
                           name=_yushang_text(yushang_r.get("SECURITY_NAME_ABBR")))
        yushang_old = yushang_by_end.get(yushang_end)
        if not yushang_old or (yushang_notice or "") > (yushang_old["notice_date"] or ""):
            yushang_by_end[yushang_end] = yushang_row
    return [yushang_by_end[k] for k in sorted(yushang_by_end, reverse=True)]


def _yushang_segments(yushang_rows: list) -> dict | None:
    yushang_values = {}
    for yushang_r in yushang_rows:
        yushang_end = _yushang_date(yushang_r.get("REPORT_DATE"))
        yushang_basis = str(yushang_r.get("MAINOP_TYPE"))
        yushang_name = _yushang_text(yushang_r.get("ITEM_NAME"))
        if (yushang_end and yushang_basis in ("2", "3") and yushang_name and not yushang_name.startswith("其中")
                and not any(s in yushang_name for s in ("合计", "补充")) and yushang_name != "其他"):
            yushang_values.setdefault((yushang_end, yushang_basis, yushang_name), yushang_r)
    if not yushang_values:
        return None
    yushang_dates = {k[0] for k in yushang_values}
    yushang_pick = max((d for d in yushang_dates if d.endswith("-12-31")), default=max(yushang_dates))
    yushang_prior = f"{int(yushang_pick[:4]) - 1:04d}{yushang_pick[4:]}"
    yushang_out = {"report": yushang_pick, "period_end": yushang_pick, "by_product": [], "by_region": []}
    for (yushang_end, yushang_basis, yushang_name), yushang_r in yushang_values.items():
        if yushang_end != yushang_pick:
            continue
        yushang_out["report"] = _yushang_text(yushang_r.get("REPORT_NAME")) or yushang_out["report"]
        yushang_rev = _yushang_number(yushang_r.get("MAIN_BUSINESS_INCOME"))
        yushang_last = _yushang_number(yushang_values.get((yushang_prior, yushang_basis, yushang_name), {}).get("MAIN_BUSINESS_INCOME"))
        yushang_out["by_product" if yushang_basis == "2" else "by_region"].append({
            "name": yushang_name, "revenue": yushang_rev, "share": _yushang_scale(yushang_r.get("MBI_RATIO"), 100),
            "gross_margin": _yushang_scale(yushang_r.get("GROSS_RPOFIT_RATIO"), 100),
            "revenue_yoy": _yushang_scale(yushang_rev / yushang_last - 1, 100) if yushang_rev is not None and yushang_last and yushang_last > 0 else None,
        })
    for yushang_key in ("by_product", "by_region"):
        yushang_out[yushang_key] = sorted(yushang_out[yushang_key], key=lambda r: r["share"] if r["share"] is not None else -math.inf, reverse=True)[:5]
    return yushang_out


def _yushang_unlocks(yushang_rows: list, yushang_asof: datetime) -> list:
    yushang_floor = (yushang_asof.astimezone(_YUSHANG_CN).date() - timedelta(days=30)).isoformat()
    yushang_out = []
    for yushang_r in yushang_rows:
        yushang_date_value = _yushang_date(yushang_r.get("FREE_DATE"))
        if yushang_date_value and yushang_date_value >= yushang_floor:
            yushang_shares = _yushang_scale(yushang_r.get("CURRENT_FREE_SHARES"), 10000)
            yushang_out.append({"date": yushang_date_value, "shares": round(yushang_shares) if yushang_shares and yushang_shares > 0 else None,
                                "ratio_of_total": _yushang_scale(yushang_r.get("TOTAL_RATIO"), 100),
                                "type": _yushang_text(yushang_r.get("FREE_SHARES_TYPE")), "holders": _yushang_number(yushang_r.get("BATCH_HOLDER_NUM"))})
    return sorted(yushang_out, key=lambda r: r["date"])[:12]


def _yushang_ttm_amount(yushang_latest: float, yushang_prior: float, yushang_same: float) -> float | None:
    yushang_terms = map(lambda yushang_amt: Decimal(str(yushang_amt)), (yushang_latest, yushang_prior, yushang_same))
    yushang_a, yushang_b, yushang_c = yushang_terms
    return _yushang_number(str(yushang_a + yushang_b - yushang_c))


def _yushang_ttm(yushang_periods_value: list) -> dict:
    yushang_last = yushang_periods_value[0]
    yushang_end = yushang_last["period_end"]
    yushang_y = int(yushang_end[:4]) - 1
    yushang_by_end = {r["period_end"]: r for r in yushang_periods_value}
    yushang_annual = yushang_by_end.get(f"{yushang_y:04d}-12-31", {})
    yushang_same = yushang_by_end.get(f"{yushang_y:04d}{yushang_end[4:]}", {})
    yushang_out = {}
    for yushang_key in ("revenue", "net_profit", "deduct_profit"):
        yushang_v = yushang_last.get(yushang_key)
        if yushang_end.endswith("-12-31"):
            yushang_out[yushang_key] = yushang_v
        else:
            yushang_prior, yushang_prev = yushang_annual.get(yushang_key), yushang_same.get(yushang_key)
            yushang_out[yushang_key] = (_yushang_ttm_amount(yushang_v, yushang_prior, yushang_prev)
                                         if None not in (yushang_v, yushang_prior, yushang_prev) else None)
    return yushang_out


def _yushang_fundamentals(yushang_sym: str, yushang_kind: str, yushang_deadline: float) -> dict:
    yushang_periods_value, yushang_received = _yushang_dc("main", yushang_sym, yushang_deadline)
    yushang_missing: dict = {}

    def yushang_optional(yushang_section):
        try:
            return _yushang_dc(yushang_section, yushang_sym, yushang_deadline)
        except RuntimeError as yushang_exc:
            yushang_missing[yushang_section] = str(yushang_exc)
            return None, None

    yushang_out = {"symbol": yushang_sym[2:], "secucode": _yushang_secu(yushang_sym), "unavailable": yushang_missing,
                   "name": yushang_periods_value[0]["name"], "data_as_of": yushang_periods_value[0]["period_end"],
                   "units": {"amount": "元", "ratio": "%", "days": "天", "shares": "股"},
                   **_yushang_metadata(yushang_received, "eastmoney_datacenter")}
    if yushang_kind == "financials":
        yushang_divs, yushang_at = yushang_optional("dividends")
        yushang_out["periods"] = [{**r, "profit_yoy": r["net_profit_yoy"]} for r in yushang_periods_value[:8]]
        yushang_out["dividends"] = None if yushang_divs is None else [{
            "plan": _yushang_text(r.get("IMPL_PLAN_PROFILE")), "per_share": _yushang_scale(r.get("PRETAX_BONUS_RMB"), 0.1),
            "progress": _yushang_text(r.get("ASSIGN_PROGRESS")), "notice_date": _yushang_date(r.get("PLAN_NOTICE_DATE")),
            "ex_date": _yushang_date(r.get("EX_DIVIDEND_DATE")), "report_period": _yushang_date(r.get("REPORT_DATE")),
        } for r in yushang_divs]
        yushang_out["sections_updated_at"] = {"dividends": _yushang_iso(yushang_at)}
        return yushang_out
    yushang_mix, yushang_mix_at = yushang_optional("mix")
    yushang_lifts, yushang_lifts_at = yushang_optional("unlocks")
    yushang_out.update(periods=yushang_periods_value[:12], ttm=_yushang_ttm(yushang_periods_value),
                       segments=_yushang_segments(yushang_mix or []),
                       unlocks=_yushang_unlocks(yushang_lifts, yushang_lifts_at) if yushang_lifts is not None else None,
                       sections_updated_at={"segments": _yushang_iso(yushang_mix_at), "unlocks": _yushang_iso(yushang_lifts_at)})
    return yushang_out


def _yushang_reports(yushang_sym: str, yushang_limit: int, yushang_deadline: float) -> dict:
    yushang_today = _yushang_now().astimezone(_YUSHANG_CN).date()
    yushang_begin = yushang_today - timedelta(days=365)
    yushang_code = yushang_sym[2:]

    def yushang_load():
        yushang_data = _yushang_json(_yushang_url(_YUSHANG_REPORTS, {
            "industryCode": "*", "pageSize": yushang_limit, "industry": "*", "rating": "*", "ratingChange": "*",
            "beginTime": yushang_begin.isoformat(), "endTime": yushang_today.isoformat(), "pageNo": 1,
            "fields": "", "qType": 0, "orgCode": "", "code": yushang_code,
        }), yushang_deadline)
        yushang_rows = yushang_data.get("data")
        yushang_hits = yushang_data.get("hits")
        if not isinstance(yushang_rows, list) or type(yushang_hits) is not int or yushang_hits < 0:
            raise RuntimeError("Eastmoney brokerage report list unavailable")
        yushang_entries = []
        yushang_seen = set()
        for yushang_r in yushang_rows:
            if not isinstance(yushang_r, dict) or yushang_r.get("stockCode") != yushang_code:
                raise RuntimeError("Eastmoney brokerage report list returned another instrument")
            yushang_title = _yushang_text(yushang_r.get("title"))
            yushang_id = yushang_r.get("infoCode")
            yushang_date_value = _yushang_date(yushang_r.get("publishDate"))
            if not (yushang_title and isinstance(yushang_id, str) and re.fullmatch(r"AP[0-9]{12,28}", yushang_id)
                    and yushang_date_value and yushang_begin.isoformat() <= yushang_date_value <= yushang_today.isoformat()):
                continue
            if yushang_id in yushang_seen:
                continue
            yushang_seen.add(yushang_id)
            yushang_entries.append({"id": yushang_id, "title": yushang_title, "published_date": yushang_date_value,
                                    "institution": _yushang_text(yushang_r.get("orgSName") or yushang_r.get("orgName")),
                                    "rating": _yushang_text(yushang_r.get("emRatingName")),
                                    "url": f"https://data.eastmoney.com/report/info/{yushang_id}.html"})
        if yushang_hits and not yushang_entries:
            raise RuntimeError("Eastmoney returned no verifiable brokerage report metadata")
        yushang_entries.sort(key=lambda r: r["published_date"], reverse=True)
        return {"symbol": yushang_code, "secucode": _yushang_secu(yushang_sym), "items": yushang_entries[:yushang_limit],
                "total": yushang_hits, "data_as_of": yushang_entries[0]["published_date"] if yushang_entries else None,
                **_yushang_metadata(_yushang_now(), "eastmoney_report_index")}

    return _yushang_cached(("reports", yushang_sym, yushang_limit, yushang_today), 900, yushang_deadline, yushang_load)


class _YushangBreadthHTML(HTMLParser):
    """Read only the public page's visible statistics table and quote timestamp."""

    def __init__(self):
        super().__init__()
        self.yushang_section_depth = 0
        self.yushang_table_seen = False
        self.yushang_in_table = False
        self.yushang_time: list[str] | None = None
        self.yushang_in_time = False
        self.yushang_row: list[str] | None = None
        self.yushang_cell: list[str] | None = None
        self.yushang_rows: list[list[str]] = []

    def handle_starttag(self, tag, attrs):
        yushang_classes = (dict(attrs).get("class") or "").split()
        if tag == "span" and "market-activity-time" in yushang_classes:
            if self.yushang_time is not None:
                raise RuntimeError("Legulegu breadth: ambiguous timestamp")
            self.yushang_time = []
            self.yushang_in_time = True
        if tag == "div":
            if "market-activity-chart-right-side-table" in yushang_classes:
                if self.yushang_section_depth or self.yushang_table_seen:
                    raise RuntimeError("Legulegu breadth: ambiguous statistics section")
                self.yushang_section_depth = 1
            elif self.yushang_section_depth:
                self.yushang_section_depth += 1
        if not self.yushang_section_depth:
            return
        if tag == "table":
            if self.yushang_table_seen:
                raise RuntimeError("Legulegu breadth: ambiguous statistics table")
            self.yushang_table_seen = self.yushang_in_table = True
        elif self.yushang_in_table:
            if tag == "tr":
                if self.yushang_row is not None:
                    raise RuntimeError("Legulegu breadth: malformed statistics row")
                self.yushang_row = []
            elif tag in ("td", "th") and self.yushang_row is not None:
                if self.yushang_cell is not None:
                    raise RuntimeError("Legulegu breadth: malformed statistics cell")
                self.yushang_cell = []

    def handle_endtag(self, tag):
        if tag == "span" and self.yushang_in_time:
            self.yushang_in_time = False
        if not self.yushang_section_depth:
            return
        if tag in ("td", "th") and self.yushang_cell is not None:
            self.yushang_row.append("".join(self.yushang_cell).strip())
            self.yushang_cell = None
        elif tag == "tr" and self.yushang_row is not None:
            if self.yushang_cell is not None:
                raise RuntimeError("Legulegu breadth: unclosed statistics cell")
            self.yushang_rows.append(self.yushang_row)
            self.yushang_row = None
        elif tag == "table" and self.yushang_in_table:
            if self.yushang_row is not None:
                raise RuntimeError("Legulegu breadth: unclosed statistics row")
            self.yushang_in_table = False
        elif tag == "div":
            self.yushang_section_depth -= 1
            if not self.yushang_section_depth and self.yushang_in_table:
                raise RuntimeError("Legulegu breadth: unclosed statistics table")

    def handle_data(self, data):
        if self.yushang_in_time:
            self.yushang_time.append(data)
        if self.yushang_cell is not None:
            self.yushang_cell.append(data)


def _yushang_breadth(yushang_deadline: float) -> dict:
    def yushang_load():
        yushang_parser = _YushangBreadthHTML()
        try:
            yushang_parser.feed(_yushang_transfer(_YUSHANG_BREADTH, yushang_deadline).decode("utf-8"))
            yushang_parser.close()
        except (ValueError, RecursionError) as yushang_exc:
            raise RuntimeError("Legulegu breadth: invalid HTML response") from yushang_exc
        yushang_labels = {"上涨", "下跌", "平盘"}
        yushang_matches = [r for r in yushang_parser.yushang_rows if yushang_labels.intersection(r[::2])]
        if (yushang_parser.yushang_section_depth or len(yushang_matches) != 1 or len(yushang_matches[0]) != 6
                or set(yushang_matches[0][::2]) != yushang_labels):
            raise RuntimeError("Legulegu breadth: missing or ambiguous advance/decline/flat row")
        yushang_row = yushang_matches[0]
        if any(not re.fullmatch(r"[0-9]{1,5}|[0-9]{1,2},[0-9]{3}", r) for r in yushang_row[1::2]):
            raise RuntimeError("Legulegu breadth: invalid stock counts")
        yushang_counts = dict(zip(yushang_row[::2], (int(r.replace(",", "")) for r in yushang_row[1::2])))
        yushang_total = sum(yushang_counts.values())
        if not yushang_total:
            raise RuntimeError("Legulegu breadth: empty stock counts")

        yushang_stamp = None
        yushang_raw = "".join(yushang_parser.yushang_time or []).strip()
        if (not yushang_parser.yushang_in_time and re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}", yushang_raw
        )):
            try:
                yushang_stamp = datetime.strptime(yushang_raw, "%Y-%m-%d %H:%M:%S").replace(
                    tzinfo=_YUSHANG_CN).astimezone(_YUSHANG_UTC)
            except (ValueError, OverflowError):
                pass
        if yushang_stamp and yushang_stamp > _yushang_now():
            yushang_stamp = None
        return {"adv": yushang_counts["上涨"], "dec": yushang_counts["下跌"], "flat": yushang_counts["平盘"],
                "total": yushang_total, "source": "legulegu_market_activity", "scope": "sh_sz_a_shares", "partial": True,
                "as_of": _yushang_iso(yushang_stamp), "up": [], "down": [], "industries": []}, yushang_stamp

    yushang_out, yushang_stamp = _yushang_cached(("breadth",), 60.0, yushang_deadline, yushang_load)
    yushang_out["stale"] = not _yushang_fresh(yushang_stamp, _yushang_now(), 120)
    return yushang_out


_YUSHANG_INDUSTRY_RANK_SIZE = 10


def _yushang_industry_page(yushang_desc: bool, yushang_deadline: float) -> tuple[int, list[dict]]:
    # Boardlist's industry filter + native BK quotes (not constituent-average returns or ETFs).
    # One bounded first page per direction is enough for the two ends of the ranking.
    yushang_wire = _yushang_json(_yushang_url(_YUSHANG_INDUSTRY, {
        "pn": 1, "pz": _YUSHANG_INDUSTRY_RANK_SIZE, "po": int(yushang_desc), "np": 1, "fltt": 2,
        "invt": 2, "fid": "f3", "fs": "m:90+t:2+f:!50", "fields": "f2,f3,f12,f13,f14,f124",
    }), yushang_deadline)
    yushang_data = yushang_wire.get("data")
    if type(yushang_wire.get("rc")) is not int or yushang_wire["rc"] != 0 or not isinstance(yushang_data, dict):
        raise RuntimeError("Eastmoney industry ranking unavailable")
    yushang_total, yushang_rows = yushang_data.get("total"), yushang_data.get("diff")
    if (type(yushang_total) is not int or yushang_total < 1 or not isinstance(yushang_rows, list)
            or len(yushang_rows) != min(yushang_total, _YUSHANG_INDUSTRY_RANK_SIZE)):
        raise RuntimeError("Eastmoney industry ranking coverage mismatch")
    yushang_out = []
    yushang_seen = set()
    for yushang_row in yushang_rows:
        if not isinstance(yushang_row, dict):
            raise RuntimeError("Eastmoney malformed industry quote")
        yushang_code = yushang_row.get("f12")
        yushang_name = _yushang_plain_market_name(yushang_row.get("f14"))
        yushang_pct = _yushang_number(yushang_row.get("f3"))
        yushang_price = _yushang_number(yushang_row.get("f2"))
        yushang_stamp = yushang_row.get("f124")
        if (not isinstance(yushang_code, str) or not re.fullmatch(r"BK[0-9]{4,6}", yushang_code)
                or yushang_code in yushang_seen or not yushang_name or yushang_row.get("f13") != 90
                or yushang_pct is None or not -100 <= yushang_pct <= 1e6 or not yushang_price or yushang_price < 0
                or type(yushang_stamp) is not int or not 0 < yushang_stamp < 32503680000):
            raise RuntimeError("Eastmoney invalid industry quote")
        yushang_out.append({"code": yushang_code, "name": yushang_name, "pct": yushang_pct,
                            "source": "东方财富行业板块指数", "proxy": None,
                            "as_of": _yushang_iso(datetime.fromtimestamp(yushang_stamp, _YUSHANG_UTC))})
        yushang_seen.add(yushang_code)
    yushang_pcts = [yushang_row["pct"] for yushang_row in yushang_out]
    if sorted(yushang_pcts, reverse=yushang_desc) != yushang_pcts:
        raise RuntimeError("Eastmoney inconsistent industry ranking order")
    return yushang_total, yushang_out


def yushang_market_request(path: str, query: str) -> dict | None:
    """Dispatch a local GET path and raw query; ValueError=input, RuntimeError=source/busy."""
    if not isinstance(path, str):
        raise ValueError("market path must be a string")
    yushang_match = _YUSHANG_ENTITY.fullmatch(path)
    if yushang_match:
        _yushang_params(query, set())
        yushang_sym = _yushang_symbol(yushang_match[1], yushang_equity=True)
        yushang_run = lambda yushang_d: _yushang_fundamentals(yushang_sym, yushang_match[2], yushang_d)
    elif path in _YUSHANG_POOLS:
        from yushang_astock import yushang_astock_request
        yushang_run = lambda yushang_d: yushang_astock_request(path, query, yushang_d)
    elif path == "/v1/astock/auction":
        from yushang_auction import yushang_auction_request
        yushang_run = lambda yushang_d: yushang_auction_request(path, query, yushang_d)
    elif path == "/v1/quotes":
        yushang_params = _yushang_params(query, {"symbols"})
        yushang_input = _yushang_symbols(yushang_params.get("symbols", ""), 50, yushang_foreign=True)
        yushang_run = lambda yushang_d: _yushang_board_quote(yushang_input, yushang_d)
    elif path == "/v1/market/breadth":
        _yushang_params(query, set())
        yushang_run = _yushang_breadth
    elif path == "/v1/stocks/kline":
        yushang_params = _yushang_params(query, {"codes", "period", "days"})
        yushang_input = _yushang_symbols(yushang_params.get("codes", ""), 12)
        yushang_period = yushang_params.get("period", "1d")
        if yushang_period not in ("1d", "1m", "5m"):
            raise ValueError("period must be 1d, 1m or 5m")
        yushang_default, yushang_max = (250, 640) if yushang_period == "1d" else (120, 320)
        yushang_count = _yushang_int(yushang_params.get("days", str(yushang_default)), yushang_max)
        yushang_run = lambda yushang_d: _yushang_bars(yushang_input, yushang_period, yushang_count, yushang_d)
    elif path == "/v1/company-profile":
        yushang_params = _yushang_params(query, {"ticker", "name"})
        if len(yushang_params) != 1:
            raise ValueError("specify exactly one of ticker or name")
        if "ticker" in yushang_params:
            yushang_sym = _yushang_symbol(yushang_params["ticker"], yushang_equity=True)
            yushang_run = lambda yushang_d: _yushang_profile(yushang_sym, yushang_d)
        else:
            yushang_run = lambda yushang_d: _yushang_profile(_yushang_resolve_name(yushang_params["name"], yushang_d), yushang_d)
    elif path == "/v1/research/reports":
        yushang_params = _yushang_params(query, {"ticker", "limit"})
        yushang_sym = _yushang_symbol(yushang_params.get("ticker", ""), yushang_equity=True)
        yushang_limit = _yushang_int(yushang_params.get("limit", "10"), 20)
        yushang_run = lambda yushang_d: _yushang_reports(yushang_sym, yushang_limit, yushang_d)
    else:
        return None
    if not _YUSHANG_ROUTE_SLOTS.acquire(blocking=False):
        raise RuntimeError("market data service busy")
    try:
        return yushang_run(time.monotonic() + _YUSHANG_ROUTE_TIMEOUT)
    finally:
        _YUSHANG_ROUTE_SLOTS.release()

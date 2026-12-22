"""Opt-in domestic list adapters. No network calls at import and no article/PDF fetches."""
from __future__ import annotations

import dataclasses
import http.client
import json
import re
import time
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from urllib.parse import urlencode, urljoin, urlsplit

from yushang_rss import YushangRawItem, yushang_http_url, yushang_parse_iso_time, yushang_strip_html


_YUSHANG_CST = timezone(timedelta(hours=8), "Asia/Shanghai")
_YUSHANG_DATE = re.compile(r"20[0-9]{2}([-/.])[0-9]{1,2}\1[0-9]{1,2}")
_YUSHANG_CLOCK = re.compile(r"20[0-9]{2}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]+)?)?(?:Z|[+-][0-9]{2}:[0-9]{2})?")
_YUSHANG_SINATITLE = re.compile(r"^【([^】]+)】\s*(.*)$")
_YUSHANG_ROW_TAG = {"li", "dd"}


class YushangChannelError(ValueError):
    """An upstream list was unavailable or did not match its known contract."""


@dataclasses.dataclass(frozen=True)
class _YushangChannel:
    yushang_name: str
    yushang_url: str
    yushang_endpoint: str
    yushang_poll_seconds: int
    yushang_timeout: int
    yushang_max_bytes: int
    yushang_max_items: int
    yushang_hosts: tuple[str, ...]
    yushang_article_path: str
    yushang_event_type: str
    yushang_market: str | None
    yushang_html: bool = False


_YUSHANG_SPECS = {
    "sina": _YushangChannel(
        "新浪财经 7×24 快讯", "https://finance.sina.com.cn/7x24/",
        "https://zhibo.sina.com.cn/api/zhibo/feed?zhibo_id=152&page=1&page_size=10&type=1",
        900, 8, 256 * 1024, 10, ("finance.sina.com.cn", "finance.sina.cn"),
        r"/7x24/20\d{2}-\d{2}-\d{2}/(?:doc-[\w-]+\.shtml|detail-[\w-]+\.d\.html)",
        "event.unclassified", None),
    "cninfo": _YushangChannel(
        "巨潮资讯 上市公司公告", "https://www.cninfo.com.cn/new/commonUrl/pageOfSearch?url=disclosure/list/search",
        "https://www.cninfo.com.cn/new/hisAnnouncement/query",
        1800, 10, 256 * 1024, 10, ("static.cninfo.com.cn",),
        r"/finalpage/20\d{2}-\d{2}-\d{2}/[0-9]+\.(?:PDF|pdf)",
        "event.filing", "market.cn_equity"),
    "sse": _YushangChannel(
        "上海证券交易所 公告", "https://www.sse.com.cn/disclosure/announcement/general/",
        "https://www.sse.com.cn/disclosure/announcement/general/",
        3600, 8, 256 * 1024, 20, ("www.sse.com.cn",),
        r"/disclosure/announcement/general/(?:[a-zA-Z0-9_]+/)*c_20\d{6}_\d+\.shtml",
        "event.filing", "market.cn_equity", True),
    "csrc": _YushangChannel(
        "中国证监会 行政处罚决定",
        "https://www.csrc.gov.cn/csrc/c101971/zfxxgk_zdgk.shtml?channelid=17d5ff2fe43e488dba825807ae40d63f",
        "https://www.csrc.gov.cn/searchList/17d5ff2fe43e488dba825807ae40d63f"
        "?_isAgg=true&_isJson=true&_pageSize=10&_template=index&_rangeTimeGte=&_channelName=&page=1",
        7200, 10, 512 * 1024, 10, ("www.csrc.gov.cn",),
        r"/csrc/(?:c101928|c101971)/c\d+/content\.shtml", "event.regulatory_action", "market.cn_equity"),
    "nbs": _YushangChannel(
        "国家统计局 数据发布", "https://www.stats.gov.cn/sj/zxfb/", "https://www.stats.gov.cn/sj/zxfb/",
        3600, 8, 256 * 1024, 20, ("www.stats.gov.cn",),
        r"/sj/zxfb/20\d{4}/t20\d{6}_\d+\.html", "event.macro_data", "market.cn_macro", True),
    "ndrc": _YushangChannel(
        "国家发展改革委 规范性文件", "https://www.ndrc.gov.cn/xxgk/zcfb/ghxwj/",
        "https://www.ndrc.gov.cn/xxgk/zcfb/ghxwj/",
        7200, 8, 256 * 1024, 20, ("www.ndrc.gov.cn",),
        r"/xxgk/zcfb/ghxwj/20\d{4}/t20\d{6}_\d+\.html", "event.policy", "market.cn_macro", True),
}

YUSHANG_CHANNELS = {yushang_id: {"name": yushang_channel.yushang_name, "url": yushang_channel.yushang_url,
                                  "poll_seconds": yushang_channel.yushang_poll_seconds}
                   for yushang_id, yushang_channel in _YUSHANG_SPECS.items()}
_YUSHANG_BY_NAME = {yushang_channel.yushang_name: yushang_id
                    for yushang_id, yushang_channel in _YUSHANG_SPECS.items()}


def _yushang_request(yushang_id: str, yushang_now: date) -> tuple[str, bytes | None]:
    yushang_spec = _YUSHANG_SPECS[yushang_id]
    if yushang_id != "cninfo":
        return yushang_spec.yushang_endpoint, None
    # Official disclosure search uses a read-only form POST. Limit to the first page
    # of a seven-day Beijing window, including weekends/holidays, without backfill.
    yushang_start = yushang_now - timedelta(days=6)
    yushang_form = {"pageNum": "1", "pageSize": "10", "column": "", "tabName": "fulltext", "plate": "",
                    "stock": "", "searchkey": "", "secid": "", "category": "", "trade": "",
                    "seDate": f"{yushang_start}~{yushang_now}", "sortName": "", "sortType": "", "isHLtitle": "false"}
    return yushang_spec.yushang_endpoint, urlencode(yushang_form).encode("ascii")


def _yushang_fetch(yushang_id: str) -> bytes:
    yushang_spec = _YUSHANG_SPECS[yushang_id]
    yushang_endpoint, yushang_form = _yushang_request(yushang_id, datetime.now(_YUSHANG_CST).date())
    yushang_parts = urlsplit(yushang_endpoint)
    yushang_route = yushang_parts.path + ("?" + yushang_parts.query if yushang_parts.query else "")
    yushang_expected = "text/html" if yushang_spec.yushang_html else "application/json"
    yushang_headers = {"User-Agent": "Antitone-Selfhosted/1.0", "Accept": yushang_expected,
                       "Accept-Encoding": "identity", "Connection": "close"}
    if yushang_form is not None:
        yushang_headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8"
    yushang_connection = http.client.HTTPSConnection(yushang_parts.hostname, timeout=yushang_spec.yushang_timeout)
    yushang_deadline = time.monotonic() + yushang_spec.yushang_timeout
    try:
        # http.client does not follow redirects or inherit browser auth, cookies or proxy settings.
        yushang_connection.request("GET" if yushang_form is None else "POST", yushang_route,
                                   body=yushang_form, headers=yushang_headers)
        yushang_socket = yushang_connection.sock
        yushang_remaining = yushang_deadline - time.monotonic()
        if yushang_remaining <= 0:
            raise YushangChannelError(f"{yushang_id}: connection exceeded time budget")
        if yushang_socket is not None:
            yushang_socket.settimeout(yushang_remaining)
        with yushang_connection.getresponse() as yushang_response:
            if yushang_response.status != 200:
                raise YushangChannelError(f"{yushang_id}: HTTP {yushang_response.status}")
            yushang_mime = yushang_response.headers.get_content_type()
            if (yushang_mime != yushang_expected or
                    yushang_response.headers.get("Content-Encoding", "identity").lower() != "identity"):
                raise YushangChannelError(f"{yushang_id}: unexpected response type or encoding ({yushang_mime})")
            yushang_length = yushang_response.length
            yushang_cap = yushang_spec.yushang_max_bytes
            if yushang_length is not None and not 0 < yushang_length <= yushang_cap:
                raise YushangChannelError(f"{yushang_id}: response size outside limit")
            yushang_body = bytearray()
            while True:
                yushang_remaining = yushang_deadline - time.monotonic()
                if yushang_remaining <= 0:
                    raise YushangChannelError(f"{yushang_id}: response exceeded time budget")
                if yushang_socket is not None and not yushang_response.isclosed():
                    yushang_socket.settimeout(yushang_remaining)
                yushang_chunk = yushang_response.read1(min(16 * 1024, yushang_cap - len(yushang_body) + 1))
                if not yushang_chunk:
                    break
                yushang_body.extend(yushang_chunk)
                if len(yushang_body) > yushang_cap:
                    raise YushangChannelError(f"{yushang_id}: response exceeded size limit")
            if not yushang_body or (yushang_length is not None and len(yushang_body) != yushang_length):
                raise YushangChannelError(f"{yushang_id}: empty or truncated response")
            return bytes(yushang_body)
    except (OSError, http.client.HTTPException) as yushang_error:
        raise YushangChannelError(f"{yushang_id}: network {type(yushang_error).__name__}: {yushang_error}") from yushang_error
    finally:
        yushang_connection.close()


def _yushang_article_ok(yushang_spec: _YushangChannel, yushang_link: str) -> bool:
    if not yushang_http_url(yushang_link):
        return False
    yushang_parts = urlsplit(yushang_link)
    return (yushang_parts.scheme == "https" and yushang_parts.hostname in yushang_spec.yushang_hosts
            and yushang_parts.port in (None, 443) and not yushang_parts.query and not yushang_parts.fragment
            and re.fullmatch(yushang_spec.yushang_article_path, yushang_parts.path, re.ASCII) is not None)


def _yushang_text(yushang_value: object) -> str:
    if not isinstance(yushang_value, str):
        return ""
    yushang_text = yushang_strip_html(yushang_value)
    return "".join(yushang_char for yushang_char in yushang_text if yushang_char.isprintable())


def _yushang_limit(yushang_text: str, yushang_limit: int) -> str:
    return yushang_text[:yushang_limit - 1].rstrip() + "…" if len(yushang_text) > yushang_limit else yushang_text


def _yushang_date_time(yushang_value: object) -> datetime:
    if not isinstance(yushang_value, str):
        raise ValueError("missing publication time")
    yushang_value = yushang_value.strip()
    if _YUSHANG_DATE.fullmatch(yushang_value):
        # The publisher printed only a local date. Represent that day as 00:00 CST;
        # do not infer clock time from a URL, HTTP header or the fetch clock.
        yushang_year, yushang_month, yushang_day = map(int, re.split(r"[-/.]", yushang_value))
        yushang_stamp = datetime(yushang_year, yushang_month, yushang_day, tzinfo=_YUSHANG_CST)
    else:
        if not _YUSHANG_CLOCK.fullmatch(yushang_value):
            raise ValueError("unrecognized publication time")
        yushang_stamp = yushang_parse_iso_time(yushang_value)
        if yushang_stamp.tzinfo is None:
            yushang_stamp = yushang_stamp.replace(tzinfo=_YUSHANG_CST)
    return yushang_stamp.astimezone(timezone.utc)


def _yushang_row_item(yushang_spec: _YushangChannel, yushang_link: str, yushang_title: str,
                      yushang_summary: str, yushang_author: str | None, yushang_epoch: datetime) -> YushangRawItem:
    if not yushang_title or not _yushang_article_ok(yushang_spec, yushang_link):
        raise ValueError("article title or source URL does not match channel")
    return YushangRawItem(yushang_link, _yushang_limit(yushang_title, 300), _yushang_limit(yushang_summary, 120),
                           yushang_author, yushang_epoch)


def _yushang_list(yushang_payload: object, *yushang_path: str) -> list:
    for yushang_key in yushang_path:
        if not isinstance(yushang_payload, dict) or yushang_key not in yushang_payload:
            raise ValueError(f"missing list: {'.'.join(yushang_path)}")
        yushang_payload = yushang_payload[yushang_key]
    if not isinstance(yushang_payload, list):
        raise ValueError(f"expected list: {'.'.join(yushang_path)}")
    return yushang_payload


def _yushang_parse_json(yushang_id: str, yushang_payload: object) -> list[YushangRawItem]:
    yushang_spec = _YUSHANG_SPECS[yushang_id]
    if not isinstance(yushang_payload, dict):
        raise ValueError("expected JSON object")
    if yushang_id == "sina":
        yushang_result = yushang_payload.get("result")
        if (not isinstance(yushang_result, dict) or not isinstance(yushang_result.get("status"), dict)
                or type(yushang_result["status"].get("code")) is not int or yushang_result["status"]["code"] != 0):
            raise ValueError("Sina feed did not report success")
        yushang_rows = _yushang_list(yushang_result, "data", "feed", "list")
    elif yushang_id == "cninfo":
        yushang_total = yushang_payload.get("totalAnnouncement")
        if type(yushang_total) is not int or yushang_total < 0:
            raise ValueError("missing disclosure total")
        if yushang_total == 0 and "announcements" in yushang_payload and yushang_payload["announcements"] in (None, []):
            return []
        yushang_rows = _yushang_list(yushang_payload, "announcements")
        if not 0 < len(yushang_rows) <= yushang_total:
            raise ValueError("inconsistent disclosure total")
    else:
        if yushang_payload.get("channelName") != "行政处罚决定":
            raise ValueError("unexpected CSRC channel")
        yushang_rows = _yushang_list(yushang_payload, "data", "results")
        yushang_total = yushang_payload["data"].get("total")
        if type(yushang_total) is not int or yushang_total < len(yushang_rows) or bool(yushang_total) != bool(yushang_rows):
            raise ValueError("inconsistent CSRC disclosure total")
    yushang_items: list[YushangRawItem] = []
    for yushang_row in yushang_rows[:yushang_spec.yushang_max_items]:
        if not isinstance(yushang_row, dict):
            raise ValueError("expected article object")
        if yushang_id == "sina":
            # Use the source-provided article URL, not an unverified link built from id.
            yushang_link = yushang_row.get("docurl")
            if yushang_link == "" or yushang_row.get("is_delete") == 1:
                continue
            if not isinstance(yushang_link, str):
                raise ValueError("missing Sina article URL field")
            yushang_text = _yushang_text(yushang_row.get("rich_text"))
            yushang_heading = _YUSHANG_SINATITLE.fullmatch(yushang_text)
            yushang_title = yushang_heading[1] if yushang_heading else _yushang_limit(yushang_text, 80)
            yushang_summary = yushang_heading[2] if yushang_heading else (yushang_text if len(yushang_text) > 80 else "")
            yushang_epoch = _yushang_date_time(yushang_row.get("create_time"))
            yushang_author = None  # Ignore staff identifiers and noncontent fields.
        elif yushang_id == "cninfo":
            yushang_adjunct = yushang_row.get("adjunctUrl")
            if not isinstance(yushang_adjunct, str):
                raise ValueError("missing disclosure attachment URL")
            yushang_link = urljoin("https://static.cninfo.com.cn/", yushang_adjunct)
            yushang_title = _yushang_text(yushang_row.get("announcementTitle"))
            if not yushang_title:
                raise ValueError("missing disclosure title")
            yushang_name = _yushang_text(yushang_row.get("secName"))
            if yushang_name and not yushang_title.startswith(yushang_name):
                yushang_title = f"{yushang_name}：{yushang_title}"
            yushang_code = _yushang_text(yushang_row.get("secCode"))
            yushang_author = yushang_code if re.fullmatch(r"[0-9]{6}", yushang_code) else None
            yushang_millis = yushang_row.get("announcementTime")
            if type(yushang_millis) is not int or not 946684800000 <= yushang_millis < 4102444800000:
                raise ValueError("invalid disclosure timestamp in milliseconds")
            yushang_epoch = datetime.fromtimestamp(yushang_millis / 1000, tz=timezone.utc)
            yushang_summary = ""  # List does not provide a licensed summary; never download the PDF.
        else:
            yushang_href = yushang_row.get("url")
            if not isinstance(yushang_href, str):
                raise ValueError("missing CSRC disclosure URL")
            yushang_link = urljoin(yushang_spec.yushang_url, yushang_href)
            yushang_title = _yushang_text(yushang_row.get("title"))
            yushang_summary = _yushang_text(yushang_row.get("memo"))
            yushang_author = None
            yushang_epoch = _yushang_date_time(yushang_row.get("publishedTimeStr"))
        yushang_items.append(_yushang_row_item(yushang_spec, yushang_link, yushang_title, yushang_summary,
                                               yushang_author, yushang_epoch))
    if yushang_rows and not yushang_items:
        raise ValueError("nonempty list had no usable article links")
    return yushang_items


@dataclasses.dataclass
class _YushangMarkup:
    yushang_tag: str
    yushang_value: str
    yushang_chunks: list[str] = dataclasses.field(default_factory=list)


@dataclasses.dataclass
class _YushangRow:
    yushang_tag: str
    yushang_anchors: list[tuple[str, str]] = dataclasses.field(default_factory=list)
    yushang_dates: list[str] = dataclasses.field(default_factory=list)
    yushang_open: list[_YushangMarkup] = dataclasses.field(default_factory=list)


class _YushangListParser(HTMLParser):
    """Read published dates in the same list row; ignore scripts and nested rows."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.yushang_stack: list[_YushangRow] = []
        self.yushang_rows: list[_YushangRow] = []
        self.yushang_ignored: str | None = None

    def handle_starttag(self, tag, attrs):
        if self.yushang_ignored:
            return
        if tag in {"script", "style", "template", "noscript"}:
            self.yushang_ignored = tag
        elif tag in _YUSHANG_ROW_TAG:
            self.yushang_stack.append(_YushangRow(tag))
        elif self.yushang_stack and tag in {"a", "span", "time"}:
            yushang_attrs = dict(attrs)
            self.yushang_stack[-1].yushang_open.append(_YushangMarkup(
                tag, (yushang_attrs.get("href") if tag == "a" else "") or ""))

    def handle_data(self, data):
        if not self.yushang_ignored and self.yushang_stack:
            for yushang_node in self.yushang_stack[-1].yushang_open:
                yushang_node.yushang_chunks.append(data)

    def handle_endtag(self, tag):
        if self.yushang_ignored:
            if self.yushang_ignored == tag:
                self.yushang_ignored = None
            return
        if not self.yushang_stack:
            return
        yushang_row = self.yushang_stack[-1]
        if tag == yushang_row.yushang_tag:
            self.yushang_rows.append(self.yushang_stack.pop())
            return
        for yushang_idx in range(len(yushang_row.yushang_open) - 1, -1, -1):
            yushang_node = yushang_row.yushang_open[yushang_idx]
            if tag != yushang_node.yushang_tag:
                continue
            del yushang_row.yushang_open[yushang_idx:]
            yushang_text = " ".join("".join(yushang_node.yushang_chunks).split())
            if tag == "a" and yushang_node.yushang_value:
                yushang_row.yushang_anchors.append((yushang_node.yushang_value, yushang_text))
            elif tag in {"span", "time"} and _YUSHANG_DATE.fullmatch(yushang_text):
                yushang_row.yushang_dates.append(yushang_text)
            break


def _yushang_parse_html(yushang_spec: _YushangChannel, yushang_html: str) -> list[YushangRawItem]:
    yushang_parser = _YushangListParser()
    yushang_parser.feed(yushang_html)
    yushang_parser.close()
    yushang_items: list[YushangRawItem] = []
    yushang_seen: set[str] = set()
    for yushang_row in yushang_parser.yushang_rows:
        for yushang_href, yushang_title in yushang_row.yushang_anchors:
            yushang_link = urljoin(yushang_spec.yushang_url, yushang_href)
            if not _yushang_article_ok(yushang_spec, yushang_link) or yushang_link in yushang_seen:
                continue
            yushang_stamps = {_yushang_date_time(yushang_value) for yushang_value in yushang_row.yushang_dates}
            if len(yushang_stamps) != 1:
                raise ValueError("article row has missing or ambiguous publication date")
            yushang_items.append(_yushang_row_item(yushang_spec, yushang_link, _yushang_text(yushang_title),
                                                   "", None, yushang_stamps.pop()))
            yushang_seen.add(yushang_link)
            if len(yushang_items) >= yushang_spec.yushang_max_items:
                return yushang_items
    if not yushang_items:
        raise ValueError("no dated article rows in published list")
    return yushang_items


def _yushang_parse_channel(yushang_id: str, yushang_data: bytes) -> list[YushangRawItem]:
    yushang_spec = _YUSHANG_SPECS[yushang_id]
    try:
        yushang_str = yushang_data.decode("utf-8-sig")
        if yushang_spec.yushang_html:
            return _yushang_parse_html(yushang_spec, yushang_str)
        yushang_raws = _yushang_parse_json(yushang_id, json.loads(yushang_str))
        # Keep upstream order and first occurrence of a URL.
        yushang_unique: dict[str, YushangRawItem] = {}
        for yushang_item in yushang_raws:
            yushang_unique.setdefault(yushang_item.yushang_link, yushang_item)
        return list(yushang_unique.values())
    except (ValueError, RecursionError, OverflowError) as yushang_error:
        raise YushangChannelError(f"{yushang_id}: invalid source data: {yushang_error}") from yushang_error


def yushang_collect_channel(yushang_channel_id: str) -> list[YushangRawItem]:
    """Fetch one fixed page of an explicitly selected channel; raise on upstream failure."""
    if yushang_channel_id not in _YUSHANG_SPECS:
        raise YushangChannelError("unknown domestic channel")
    return _yushang_parse_channel(yushang_channel_id, _yushang_fetch(yushang_channel_id))


def yushang_channel_meta(yushang_source_name: str, yushang_title: str, yushang_url: str) -> dict:
    """Give the desktop conservative routing hints; leave unknown/RSS sources alone."""
    yushang_id = _YUSHANG_BY_NAME.get(yushang_source_name)
    if yushang_id is None or not _yushang_article_ok(_YUSHANG_SPECS[yushang_id], yushang_url):
        return {}
    yushang_spec = _YUSHANG_SPECS[yushang_id]
    yushang_markets = [yushang_spec.yushang_market] if yushang_spec.yushang_market else []
    if yushang_id == "sina":
        # The publisher and language do not imply the reported event is Chinese.
        # Only explicit market names add routing hints (in title order).
        yushang_cues = {"A股": "market.cn_equity", "沪深两市": "market.cn_equity", "港股": "market.hk_equity",
                        "恒生指数": "market.hk_equity", "美股": "market.us_equity"}
        yushang_markets = list(dict.fromkeys(yushang_cues[yushang_key] for yushang_key in
                                            re.findall("|".join(yushang_cues), yushang_title)))
    return {"markets": yushang_markets, "sectors": [], "tickers": [], "event_type": yushang_spec.yushang_event_type}

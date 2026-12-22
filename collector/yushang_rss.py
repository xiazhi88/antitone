"""Parse RSS and Atom entries into normalized items; see README.md for supported formats."""
from __future__ import annotations

import dataclasses
import html
import re
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit
from xml.etree import ElementTree as ET


# Normalize inline markup without fetching article pages.
_YUSHANG_TAG_RE = re.compile(r"<[^>]+>")
_YUSHANG_WS_RE = re.compile(r"\s+")
_YUSHANG_XML_BASE = "{http://www.w3.org/XML/1998/namespace}base"
_YUSHANG_TRACKING_PARAMS = {"fbclid", "gclid", "mc_cid", "mc_eid"}


def yushang_strip_html(yushang_raw: str) -> str:
    yushang_text = _YUSHANG_TAG_RE.sub(" ", yushang_raw or "")
    yushang_text = html.unescape(yushang_text)
    return _YUSHANG_WS_RE.sub(" ", yushang_text).strip()


# Keep XML decoding separate from normalization and event grouping.
@dataclasses.dataclass(frozen=True)
class YushangRawItem:
    yushang_link: str
    yushang_title: str
    yushang_body: str
    yushang_author: str | None
    yushang_epoch: datetime | None


class YushangFeedError(ValueError):
    pass


class _YushangFeedBuilder(ET.TreeBuilder):
    def doctype(self, name, pubid, system):
        raise YushangFeedError("feed DTDs are not supported")


def yushang_http_url(yushang_value: str) -> bool:
    if not yushang_value or re.search(r"[\s\x00-\x1f\x7f\\]", yushang_value):
        return False
    try:
        yushang_parts = urlsplit(yushang_value)
        return (yushang_parts.scheme in {"http", "https"} and bool(yushang_parts.hostname)
                and yushang_parts.username is None and yushang_parts.password is None
                and yushang_parts.port != 0)
    except ValueError:
        return False


def yushang_url_key(yushang_url: str) -> str:
    """Adapt original URL normalization for identity only; retain case-sensitive paths."""
    yushang_parts = urlsplit(yushang_url)
    yushang_query = [
        (yushang_k, yushang_v) for yushang_k, yushang_v in parse_qsl(yushang_parts.query, keep_blank_values=True)
        if not yushang_k.lower().startswith("utm_") and yushang_k.lower() not in _YUSHANG_TRACKING_PARAMS
    ]
    yushang_port = yushang_parts.port
    yushang_netloc = yushang_parts.netloc.lower()
    if (yushang_parts.scheme, yushang_port) in {("http", 80), ("https", 443)}:
        yushang_netloc = yushang_netloc.rsplit(":", 1)[0]
    return urlunsplit((yushang_parts.scheme, yushang_netloc, yushang_parts.path or "/",
                       urlencode(yushang_query), ""))


def _yushang_tag(yushang_node: ET.Element) -> str:
    return yushang_node.tag.rsplit("}", 1)[-1]


def _yushang_child(yushang_node: ET.Element, *yushang_names: str) -> ET.Element | None:
    for yushang_name in yushang_names:
        for yushang_child in yushang_node:
            if _yushang_tag(yushang_child) == yushang_name:
                return yushang_child
    return None


def _yushang_text(yushang_node: ET.Element | None) -> str:
    return " ".join(yushang_node.itertext()).strip() if yushang_node is not None else ""


def _yushang_base(yushang_node: ET.Element, yushang_base: str) -> str:
    return urljoin(yushang_base, yushang_node.get(_YUSHANG_XML_BASE, ""))


def _yushang_article_link(yushang_entry: ET.Element, yushang_parent_base: str, yushang_feed_url: str,
                          yushang_atom: bool) -> str:
    try:
        yushang_base = _yushang_base(yushang_entry, yushang_parent_base)
    except ValueError:
        return ""
    yushang_links = [yushang_link for yushang_link in yushang_entry if _yushang_tag(yushang_link) == "link"
                    and yushang_link.get("rel", "alternate") in
                    {"alternate", "http://www.iana.org/assignments/relation/alternate"}
                    and yushang_link.get("type", "").split(";", 1)[0].strip().lower() not in
                    {"application/rss+xml", "application/atom+xml"}]
    if yushang_atom:
        yushang_links.sort(key=lambda yushang_link: yushang_link.get("type", "text/html") not in
                           {"text/html", "application/xhtml+xml"})
    else:
        # Prefer native RSS item link over embedded Atom links; RSS guid is a
        # valid fallback only when the publisher marks it as a permalink.
        yushang_links.sort(key=lambda yushang_link: bool(yushang_link.get("href")))
        yushang_guid = _yushang_child(yushang_entry, "guid")
        if (yushang_guid is not None and yushang_guid.get("isPermaLink", "true").lower() == "true"
                and yushang_http_url(_yushang_text(yushang_guid))):
            yushang_links.append(yushang_guid)
    yushang_feed_key = yushang_url_key(yushang_feed_url) if yushang_http_url(yushang_feed_url) else None
    for yushang_link in yushang_links:
        yushang_href = (yushang_link.get("href") or _yushang_text(yushang_link)).strip()
        if not yushang_href:
            continue
        try:
            yushang_resolved = urljoin(_yushang_base(yushang_link, yushang_base), yushang_href)
        except ValueError:
            continue
        if yushang_http_url(yushang_resolved) and yushang_url_key(yushang_resolved) != yushang_feed_key:
            return yushang_resolved
    return ""


def yushang_parse_iso_time(yushang_value: str) -> datetime:
    # CPython 3.10 requires three or six fractional digits (3.11 accepts variable width).
    yushang_value = re.sub(r"(?<=:[0-9]{2})\.([0-9]+)(?=Z|[+-][0-9]{2}:[0-9]{2}$|$)",
                          lambda m: "." + m.group(1)[:6].ljust(6, "0"), yushang_value)
    return datetime.fromisoformat(yushang_value.replace("Z", "+00:00"))


def _yushang_epoch(yushang_entry: ET.Element, yushang_atom: bool) -> datetime | None:
    # Deliberately do not reuse the archived updated_parsed fallback, or runner.to_utc's
    # clock-now fallback: neither establishes a publication time.
    yushang_keys = ("published", "issued") if yushang_atom else ("pubDate", "{http://purl.org/dc/elements/1.1/}date")
    for yushang_key in yushang_keys:
        yushang_node = next((yushang_node for yushang_node in yushang_entry
                             if yushang_node.tag == yushang_key or _yushang_tag(yushang_node) == yushang_key), None)
        yushang_value = _yushang_text(yushang_node)
        if not yushang_value:
            continue
        try:
            yushang_date = yushang_parse_iso_time(yushang_value)
        except ValueError:
            try:
                yushang_date = parsedate_to_datetime(yushang_value)
            except (ValueError, TypeError, OverflowError):
                continue
        if yushang_date.tzinfo is not None:
            try:
                return yushang_date.astimezone(timezone.utc)
            except (ValueError, OverflowError):
                continue
    return None


def yushang_decode_legacy(data: bytes, encoding: str) -> str:
    # Use the host system converter only for a known legacy encoding missing in a slim runtime.
    import sys
    import subprocess
    supported={'gbk':'GBK','gb2312':'GB2312','gb18030':'GB18030','big5':'BIG5','big5-hkscs':'BIG5-HKSCS','big5hkscs':'BIG5-HKSCS'}
    key=encoding.lower()
    if key not in supported or len(data)>4*1024*1024:
        raise ValueError('unsupported encoding or input size')
    try:
        return data.decode(key)
    except (LookupError,ImportError):
        if sys.platform!='darwin':raise
        try:
            conv=subprocess.run(['/usr/bin/iconv','-f',supported[key],'-t','UTF-8'],input=data,capture_output=True,env={},timeout=4,check=True)
        except (OSError,subprocess.SubprocessError) as err:
            raise ValueError('macOS encoding conversion unavailable') from err
        return conv.stdout.decode('utf-8')


def yushang_parse_feed(yushang_data: bytes, yushang_feed_url: str) -> list[YushangRawItem]:
    try:
        declaration=re.match(br"<\?xml\s[^?]{0,200}?encoding\s*=\s*['\"](gbk|gb2312|gb18030|big5|big5-?hkscs)['\"]",yushang_data,re.I)
        if declaration:
            a,b=declaration.span(1)
            yushang_data=yushang_decode_legacy(yushang_data[:a]+b'UTF-8'+yushang_data[b:],declaration[1].decode('ascii')).encode('utf-8')
        yushang_root = ET.fromstring(yushang_data, parser=ET.XMLParser(target=_YushangFeedBuilder()))
    except (ET.ParseError, LookupError, ValueError, UnicodeError) as yushang_exc:
        raise YushangFeedError("invalid RSS/Atom XML") from yushang_exc
    yushang_type = _yushang_tag(yushang_root)
    yushang_root_base = _yushang_base(yushang_root, yushang_feed_url)
    yushang_atom = yushang_type == "feed"
    if yushang_atom or yushang_type == "RDF":
        yushang_container = yushang_root
        yushang_parent_base = yushang_root_base
    elif yushang_type == "rss":
        yushang_container = _yushang_child(yushang_root, "channel")
        if yushang_container is None:
            raise YushangFeedError("RSS channel is missing")
        yushang_parent_base = _yushang_base(yushang_container, yushang_root_base)
    else:
        raise YushangFeedError("only RSS/RDF and Atom are supported")
    yushang_items = []
    for yushang_entry in yushang_container:
        if _yushang_tag(yushang_entry) != ("entry" if yushang_atom else "item"):
            continue
        yushang_link = _yushang_article_link(yushang_entry, yushang_parent_base, yushang_feed_url, yushang_atom)
        yushang_title = yushang_strip_html(_yushang_text(_yushang_child(yushang_entry, "title")))
        yushang_body = yushang_strip_html(_yushang_text(_yushang_child(yushang_entry, "content", "encoded")))
        if not yushang_body:
            yushang_body = yushang_strip_html(_yushang_text(_yushang_child(yushang_entry, "summary", "description")))
        yushang_author = _yushang_child(yushang_entry, "author", "creator")
        if yushang_atom and yushang_author is not None:
            yushang_author = _yushang_child(yushang_author, "name")
        yushang_items.append(YushangRawItem(yushang_link, yushang_title, yushang_body,
                                          _yushang_text(yushang_author)[:1000] or None,
                                          _yushang_epoch(yushang_entry, yushang_atom)))
    return yushang_items

"""Strict, offline source-pack validation and a public-only HTTPS fetch path."""
from __future__ import annotations

import hashlib
import http.client
import ipaddress
import json
import re
import socket
import ssl
import time
from urllib.parse import urljoin, urlsplit

YUSHANG_PACK_LIMIT = 64 * 1024
# The outer JSON string can escape each ASCII character as six bytes.
YUSHANG_PACK_INPUT_LIMIT = 6 * YUSHANG_PACK_LIMIT + 1024
_YUSHANG_SCHEMA = "antitone.sources/v1"
_YUSHANG_ID = re.compile(r"[a-z][a-z0-9.-]{2,63}\Z")
_YUSHANG_DIGEST = re.compile(r"[0-9a-f]{64}\Z")
_YUSHANG_UNSAFE_URL = re.compile(r'[^\x21-\x7e]|[<>"{}|^`#\\]|%(?![0-9a-fA-F]{2})')
_YUSHANG_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\Z", re.ASCII)
_YUSHANG_LOCAL_TLDS = {"localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "corp", "arpa",
                       "onion", "invalid", "test", "example", "alt"}
# Reject special-purpose ranges across Python versions, including common IPv6
# transition ranges which can carry IPv4 addresses in otherwise global space.
_YUSHANG_V4_EXCLUDED = tuple(map(ipaddress.ip_network, ("192.0.0.0/24", "192.88.99.0/24")))
_YUSHANG_V6_GLOBAL = ipaddress.ip_network("2000::/3")
_YUSHANG_V6_EXCLUDED = tuple(map(ipaddress.ip_network, ("2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20")))
_YUSHANG_REDIRECTS = 4


class YushangPackError(ValueError):
    """Fixed messages suitable for the manager; never echo unvalidated input."""


def yushang_pack_id(yushang_value) -> bool:
    return isinstance(yushang_value, str) and bool(_YUSHANG_ID.fullmatch(yushang_value))


def yushang_pack_version(yushang_value) -> bool:
    return type(yushang_value) is int and 1 <= yushang_value <= 2147483647


def yushang_pack_digest(yushang_value) -> bool:
    return isinstance(yushang_value, str) and bool(_YUSHANG_DIGEST.fullmatch(yushang_value))


def _yushang_text(yushang_value, yushang_limit: int, *, yushang_allow_empty: bool = False) -> str:
    if (not isinstance(yushang_value, str) or len(yushang_value) > yushang_limit or not yushang_value.isprintable() or
            (not yushang_allow_empty and not yushang_value.strip())):
        yushang_minimum = 0 if yushang_allow_empty else 1
        raise YushangPackError(f"pack/source text must be printable and {yushang_minimum}–{yushang_limit} characters")
    return yushang_value.strip()


def _yushang_public_ip(yushang_address) -> bool:
    if (not yushang_address.is_global or yushang_address.is_multicast or yushang_address.is_reserved or
            yushang_address.is_loopback or yushang_address.is_link_local or yushang_address.is_private or
            yushang_address.is_unspecified):
        return False
    if yushang_address.version == 4:
        return not any(yushang_address in yushang_net for yushang_net in _YUSHANG_V4_EXCLUDED)
    return (yushang_address in _YUSHANG_V6_GLOBAL and
            not any(yushang_address in yushang_net for yushang_net in _YUSHANG_V6_EXCLUDED))


def _yushang_endpoint(yushang_url):
    if (not isinstance(yushang_url, str) or len(yushang_url) > 2048 or _YUSHANG_UNSAFE_URL.search(yushang_url)):
        raise YushangPackError("invalid pack feed URL")
    try:
        yushang_parts = urlsplit(yushang_url)
        yushang_host = yushang_parts.hostname
        if (yushang_parts.scheme != "https" or not yushang_host or yushang_parts.port not in {None, 443} or
                yushang_parts.username is not None or yushang_parts.password is not None):
            raise ValueError()
        yushang_authority = (r"\[[0-9a-fA-F:.]+\](?::443)?" if yushang_parts.netloc.startswith("[")
                             else r"[a-zA-Z0-9.\-]+(?::443)?")
        if re.fullmatch(yushang_authority, yushang_parts.netloc) is None:
            raise ValueError()
    except ValueError as yushang_exc:
        raise YushangPackError("pack feed URLs require HTTPS on port 443 without credentials or fragments") from yushang_exc

    yushang_host = yushang_host.removesuffix(".")
    try:
        yushang_ip = ipaddress.ip_address(yushang_host)
    except ValueError:
        yushang_labels = yushang_host.split(".")
        if (len(yushang_host) > 253 or len(yushang_labels) < 2 or
                not all(_YUSHANG_LABEL.fullmatch(yushang_label) for yushang_label in yushang_labels) or
                not re.fullmatch(r"[a-z][a-z0-9-]*", yushang_labels[-1]) or
                re.fullmatch(r"0x[0-9a-f]+", yushang_labels[-1]) or yushang_labels[-1] in _YUSHANG_LOCAL_TLDS):
            raise YushangPackError("pack feed URLs require a public host")
        yushang_ip = None
    else:
        if not _yushang_public_ip(yushang_ip):
            raise YushangPackError("pack feed URLs require a public host")

    # v1 fails closed on query strings (credential names/encodings vary). HKEX
    # needs a literal language selector; do not allow arbitrary query values.
    if "?" in yushang_url and not (yushang_parts.query == "sc_lang=en" and
                                  (yushang_host == "hkex.com.hk" or yushang_host.endswith(".hkex.com.hk"))):
        raise YushangPackError("pack feed URL query parameters are not allowed except HKEX sc_lang=en")
    return yushang_parts, yushang_host, yushang_ip


def yushang_pack_source(yushang_entry) -> dict:
    if not isinstance(yushang_entry, dict) or set(yushang_entry) != {"name", "url", "category"}:
        raise YushangPackError("pack sources must contain only name, url, and category")
    _yushang_endpoint(yushang_entry["url"])
    return {"name": _yushang_text(yushang_entry["name"], 120), "url": yushang_entry["url"],
            "category": _yushang_text(yushang_entry["category"], 40, yushang_allow_empty=True)}


def yushang_pack_record(yushang_entry) -> dict:
    if (not isinstance(yushang_entry, dict) or set(yushang_entry) != {"name", "version", "digest"} or
            not yushang_pack_version(yushang_entry["version"]) or not yushang_pack_digest(yushang_entry["digest"])):
        raise YushangPackError("invalid stored pack version")
    return {**yushang_entry, "name": _yushang_text(yushang_entry["name"], 120)}


def _yushang_unique_keys(yushang_pairs):
    yushang_result = {}
    for yushang_key, yushang_value in yushang_pairs:
        if yushang_key in yushang_result:
            raise YushangPackError("pack JSON must not repeat keys")
        yushang_result[yushang_key] = yushang_value
    return yushang_result


def yushang_read_pack(yushang_text, yushang_url_identity) -> tuple[dict, str]:
    if not isinstance(yushang_text, str):
        raise YushangPackError("pack must be the original UTF-8 JSON string")
    try:
        yushang_bytes = yushang_text.encode("utf-8")
    except UnicodeError as yushang_exc:
        raise YushangPackError("pack must be UTF-8") from yushang_exc
    if len(yushang_bytes) > YUSHANG_PACK_LIMIT:
        raise YushangPackError("pack exceeds 64 KiB")
    try:
        yushang_pack = json.loads(yushang_text, object_pairs_hook=_yushang_unique_keys)
    except YushangPackError:
        raise
    except (ValueError, RecursionError) as yushang_exc:
        raise YushangPackError("invalid pack JSON") from yushang_exc
    if (not isinstance(yushang_pack, dict) or set(yushang_pack) != {"schema", "id", "version", "name", "sources"} or
            yushang_pack["schema"] != _YUSHANG_SCHEMA or not yushang_pack_id(yushang_pack["id"]) or
            not yushang_pack_version(yushang_pack["version"]) or not isinstance(yushang_pack["sources"], list) or
            not 1 <= len(yushang_pack["sources"]) <= 32):
        raise YushangPackError("expected antitone.sources/v1 with a valid id, version, name, and 1–32 sources")
    yushang_name = _yushang_text(yushang_pack["name"], 120)
    yushang_sources = [yushang_pack_source(yushang_source) for yushang_source in yushang_pack["sources"]]
    if (len({yushang_source["name"] for yushang_source in yushang_sources}) != len(yushang_sources) or
            len({yushang_url_identity(yushang_source["url"]) for yushang_source in yushang_sources}) != len(yushang_sources)):
        raise YushangPackError("pack source names and URLs must be unique")
    return {**yushang_pack, "name": yushang_name, "sources": yushang_sources}, hashlib.sha256(yushang_bytes).hexdigest()


def _yushang_diff_source(yushang_source: dict) -> dict:
    return {yushang_key: yushang_source[yushang_key] for yushang_key in ("name", "url", "category")}


def yushang_pack_plan(yushang_config: dict, yushang_pack: dict, yushang_digest: str, yushang_revision: str,
                      yushang_stopped: bool, yushang_max_sources: int, yushang_url_identity) -> tuple[dict, dict]:
    yushang_id = yushang_pack["id"]
    yushang_record = yushang_config["packs"].get(yushang_id)
    yushang_owned = [yushang_source for yushang_source in yushang_config["sources"] if yushang_source.get("pack_id") == yushang_id]
    yushang_other = [yushang_source for yushang_source in yushang_config["sources"] if yushang_source.get("pack_id") != yushang_id]
    yushang_candidate = yushang_pack["sources"]
    yushang_old_by_name = {yushang_source["name"]: yushang_source for yushang_source in yushang_owned}
    yushang_names = {yushang_source["name"] for yushang_source in yushang_candidate}
    # Match exact names first, then match URL on unmatched rows for a rename.
    yushang_old_by_url = {yushang_url_identity(yushang_source["url"]): yushang_source for yushang_source in yushang_owned
                         if yushang_source["name"] not in yushang_names}
    yushang_matched, yushang_added, yushang_changed = set(), [], []
    for yushang_source in yushang_candidate:
        yushang_old = (yushang_old_by_name.get(yushang_source["name"]) or
                       yushang_old_by_url.get(yushang_url_identity(yushang_source["url"])))
        if yushang_old is None:
            yushang_added.append(yushang_source)
        else:
            yushang_matched.add(yushang_old["name"])
            if yushang_source != _yushang_diff_source(yushang_old):
                yushang_changed.append({**yushang_source, "old_url": yushang_old["url"]})
    yushang_removed = [_yushang_diff_source(yushang_source) for yushang_source in yushang_owned
                       if yushang_source["name"] not in yushang_matched]

    yushang_conflicts = []
    yushang_unchanged = False
    if yushang_record is not None:
        if yushang_record["version"] > yushang_pack["version"]:
            yushang_conflicts.append("pack version is older than the installed version")
        elif yushang_record["version"] == yushang_pack["version"]:
            if (yushang_record["digest"] == yushang_digest and yushang_record["name"] == yushang_pack["name"] and
                    not (yushang_added or yushang_changed or yushang_removed)):
                yushang_unchanged = True
            else:
                yushang_conflicts.append("same pack version differs from the installed file or sources")
    if len(yushang_other) + len(yushang_candidate) > yushang_max_sources:
        yushang_conflicts.append(f"at most {yushang_max_sources} sources are allowed after merging")
    yushang_other_names = {yushang_source["name"] for yushang_source in yushang_other}
    yushang_other_urls = {yushang_url_identity(yushang_source["url"]) for yushang_source in yushang_other}
    for yushang_source in yushang_candidate:
        if yushang_source["name"] in yushang_other_names:
            yushang_conflicts.append(f"source name already exists outside this pack: {yushang_source['name']}")
        if yushang_url_identity(yushang_source["url"]) in yushang_other_urls:
            yushang_conflicts.append(f"source URL already exists outside this pack: {yushang_source['url']}")
    yushang_preview = {"id": yushang_id, "name": yushang_pack["name"], "version": yushang_pack["version"],
                       "revision": yushang_revision, "can_apply": yushang_stopped and not yushang_conflicts,
                       "unchanged": yushang_unchanged, "added": yushang_added, "changed": yushang_changed,
                       "removed": yushang_removed, "conflicts": yushang_conflicts}
    # Retain the order of sources outside this pack; insert at the old pack's first position.
    yushang_index = next((yushang_index for yushang_index, yushang_source in enumerate(yushang_config["sources"])
                          if yushang_source.get("pack_id") == yushang_id), len(yushang_other))
    yushang_next = {"sources": [*yushang_other[:yushang_index],
                                *({**yushang_source, "pack_id": yushang_id} for yushang_source in yushang_candidate),
                                *yushang_other[yushang_index:]],
                     "packs": {**yushang_config["packs"], yushang_id: {"name": yushang_pack["name"],
                               "version": yushang_pack["version"], "digest": yushang_digest}}}
    return yushang_preview, yushang_next


def _yushang_addresses(yushang_host: str, yushang_ip) -> list:
    if yushang_ip is not None:
        if yushang_ip.version == 4:
            return [(socket.AF_INET, (str(yushang_ip), 443))]
        return [(socket.AF_INET6, (str(yushang_ip), 443, 0, 0))]
    # Absolute DNS name avoids search suffix expansion. Every result must be
    # public; connect uses only one of these checked numeric addresses.
    yushang_records = socket.getaddrinfo(yushang_host + ".", 443, socket.AF_UNSPEC, socket.SOCK_STREAM, socket.IPPROTO_TCP)
    yushang_addresses = []
    for yushang_family, _, _, _, yushang_sockaddr in yushang_records:
        yushang_address = ipaddress.ip_address(yushang_sockaddr[0])
        if (yushang_family != (socket.AF_INET if yushang_address.version == 4 else socket.AF_INET6) or
                yushang_sockaddr[1:] != ((443,) if yushang_address.version == 4 else (443, 0, 0)) or
                getattr(yushang_address, "scope_id", None) is not None or not _yushang_public_ip(yushang_address)):
            raise YushangPackError("pack feed DNS resolved to a non-public address")
        yushang_candidate = (yushang_family, yushang_sockaddr)
        if yushang_candidate not in yushang_addresses:
            yushang_addresses.append(yushang_candidate)
    if not yushang_addresses:
        raise YushangPackError("pack feed DNS returned no usable addresses")
    return yushang_addresses[:8]


def _yushang_remaining(yushang_deadline: float) -> float:
    yushang_seconds = yushang_deadline - time.monotonic()
    if yushang_seconds <= 0:
        raise TimeoutError("pack feed connection timed out")
    return yushang_seconds


class _YushangPinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self, yushang_host, yushang_addresses, yushang_context, yushang_deadline):
        super().__init__(yushang_host, 443, timeout=_yushang_remaining(yushang_deadline), context=yushang_context)
        self.yushang_addresses = yushang_addresses
        self.yushang_deadline = yushang_deadline
        self.yushang_context = yushang_context

    def connect(self):
        yushang_error = None
        for yushang_family, yushang_sockaddr in self.yushang_addresses:
            yushang_socket = socket.socket(yushang_family, socket.SOCK_STREAM, socket.IPPROTO_TCP)
            try:
                yushang_socket.settimeout(_yushang_remaining(self.yushang_deadline))
                yushang_socket.connect(yushang_sockaddr)
                yushang_socket.settimeout(_yushang_remaining(self.yushang_deadline))
                # The pinned address is for routing only; the original host
                # remains the HTTP Host and the TLS verification/SNI identity.
                self.sock = self.yushang_context.wrap_socket(yushang_socket, server_hostname=self.host)
                self.sock.settimeout(_yushang_remaining(self.yushang_deadline))
                return
            except BaseException as yushang_exc:
                yushang_socket.close()
                if self.sock is not None:
                    self.sock.close()
                    self.sock = None
                if not isinstance(yushang_exc, OSError):
                    raise
                yushang_error = yushang_exc
        if yushang_error is not None:
            raise yushang_error
        raise YushangPackError("pack feed has no validated HTTPS destination")


def yushang_fetch_pack(yushang_url: str, yushang_limit: int, yushang_headers: dict) -> tuple[bytes, str]:
    # Client-mode TLS verifies certificates and hostnames. Build the context
    # directly so an inherited SSLKEYLOGFILE does not write session secrets.
    yushang_context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    yushang_context.load_default_certs()
    yushang_deadline = time.monotonic() + 12
    for yushang_hop in range(_YUSHANG_REDIRECTS + 1):
        yushang_parts, yushang_host, yushang_ip = _yushang_endpoint(yushang_url)
        yushang_addresses = _yushang_addresses(yushang_host, yushang_ip)
        yushang_conn = _YushangPinnedHTTPS(yushang_host, yushang_addresses, yushang_context, yushang_deadline)
        yushang_target = yushang_parts.path or "/"
        if yushang_parts.query:
            yushang_target += "?" + yushang_parts.query
        try:
            yushang_conn.request("GET", yushang_target, headers=yushang_headers)
            with yushang_conn.getresponse() as yushang_reply:
                if yushang_reply.status in {301, 302, 303, 307, 308}:
                    yushang_locations = [yushang_value for yushang_key, yushang_value in yushang_reply.getheaders()
                                         if yushang_key.lower() == "location"]
                    if (yushang_hop == _YUSHANG_REDIRECTS or len(yushang_locations) != 1 or
                            not 1 <= len(yushang_locations[0]) <= 2048 or _YUSHANG_UNSAFE_URL.search(yushang_locations[0])):
                        raise YushangPackError("invalid pack feed redirect or redirect limit reached")
                    yushang_url = urljoin(yushang_url, yushang_locations[0])
                elif 200 <= yushang_reply.status < 300:
                    yushang_data = bytearray()
                    while len(yushang_data) <= yushang_limit:
                        _yushang_remaining(yushang_deadline)
                        yushang_chunk = yushang_reply.read1(min(65536, yushang_limit + 1 - len(yushang_data)))
                        if not yushang_chunk:
                            break
                        yushang_data.extend(yushang_chunk)
                    return bytes(yushang_data), yushang_url
                else:
                    raise YushangPackError(f"pack feed returned HTTP {yushang_reply.status}")
        finally:
            yushang_conn.close()
    raise YushangPackError("pack feed redirect limit reached")

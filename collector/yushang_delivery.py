"""Public webhook delivery. Only `retry` is safe for automatic requeueing."""
from __future__ import annotations

import errno
import html
import http.client
import ipaddress
import json
import queue
import re
import socket
import ssl
import threading
import time
import unicodedata
from urllib.parse import urlsplit

from yushang_packs import _yushang_public_ip

_YUSHANG_PLATFORMS = {
    'wecom': ('qyapi.weixin.qq.com', '/cgi-bin/webhook/send', 'key'),
    'feishu': ('open.feishu.cn', '/open-apis/bot/v2/hook/', None),
    'dingtalk': ('oapi.dingtalk.com', '/robot/send', 'access_token'),
}
_YUSHANG_BAD_URL = re.compile(r'[^\x21-\x7e]|[<>"{}|^`#\\]|%(?![0-9a-fA-F]{2})|%(?:0[0-9a-f]|1[0-9a-f]|7f)', re.I)
_YUSHANG_TOKEN = re.compile(r'[A-Za-z0-9_-]{1,256}\Z')
_YUSHANG_LABEL = re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\Z')
_YUSHANG_LOCAL_TLDS = frozenset('localhost local localdomain internal intranet lan home corp arpa onion invalid test example alt'.split())
_YUSHANG_KIND = re.compile(r'[a-z][a-z0-9_-]{0,39}\Z')
_YUSHANG_EVENT = re.compile(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\Z')
_YUSHANG_LIMITED = {'wecom': {45009}, 'feishu': {11232, 99991400}, 'dingtalk': {130101}}
_YUSHANG_REJECTED = {'wecom': {40001, 40014, 40058, 41001, 93000},
                     'feishu': {9499, 19021, 19022, 19024}, 'dingtalk': {310000}}
_YUSHANG_HTTP_REJECTED = {400, 401, 403, 404, 405, 410, 411, 413, 414, 415, 422, 431}
_YUSHANG_SENT = ('sent', '接收方已确认接收。')
_YUSHANG_UNKNOWN = ('unknown', '未确认接收，请核对目标端；不会自动重发。')
_YUSHANG_RATE_LIMIT = ('retry', '接收方明确限流，可稍后重试。')
_YUSHANG_CONNECT_RETRY = ('retry', '发送前连接未建立，可稍后重试。')
_YUSHANG_RESPONSE_LIMIT = 16 * 1024
_YUSHANG_HEADER_LIMIT = 16 * 1024
_YUSHANG_INPUT_LIMIT = 64 * 1024
_YUSHANG_SEND_LIMIT = 32 * 1024
_YUSHANG_TIMEOUT = 10
_YUSHANG_DNS_SLOTS = threading.BoundedSemaphore(4)


class _YushangUnsafeAddress(ValueError):
    """An invalid endpoint or a DNS result outside the public address space."""


def _yushang_endpoint(yushang_platform: str, yushang_url: str):
    if not isinstance(yushang_platform, str) or (yushang_platform != 'custom' and yushang_platform not in _YUSHANG_PLATFORMS):
        raise ValueError('不支持该推送平台。')
    yushang_error = '地址须为 443 端口的公开 HTTPS，不得含用户凭据或片段。'
    if not isinstance(yushang_url, str) or not 1 <= len(yushang_url) <= 2048 or _YUSHANG_BAD_URL.search(yushang_url):
        raise _YushangUnsafeAddress(yushang_error)
    try:
        yushang_parts = urlsplit(yushang_url)
        yushang_host = yushang_parts.hostname
        if (yushang_parts.scheme != 'https' or not yushang_host or yushang_parts.port not in (None, 443) or
                yushang_parts.username is not None or yushang_parts.password is not None):
            raise ValueError()
        yushang_authority = (r'\[[0-9a-fA-F:.]+\](?::443)?' if yushang_parts.netloc.startswith('[')
                             else r'[a-zA-Z0-9.\-]+(?::443)?')
        if not re.fullmatch(yushang_authority, yushang_parts.netloc) or yushang_parts.path.startswith('//'):
            raise ValueError()
    except ValueError:
        raise _YushangUnsafeAddress(yushang_error) from None
    if yushang_platform != 'custom':
        yushang_domain, yushang_path, yushang_param = _YUSHANG_PLATFORMS[yushang_platform]
        if yushang_param is None:
            yushang_matches = (yushang_parts.path.startswith(yushang_path) and '?' not in yushang_url and
                               _YUSHANG_TOKEN.fullmatch(yushang_parts.path[len(yushang_path):]))
        else:
            yushang_prefix = yushang_param + '='
            yushang_matches = (yushang_parts.path == yushang_path and yushang_parts.query.startswith(yushang_prefix) and
                               _YUSHANG_TOKEN.fullmatch(yushang_parts.query[len(yushang_prefix):]))
        if yushang_host != yushang_domain or not yushang_matches:
            raise _YushangUnsafeAddress('请使用该平台官方自定义机器人的地址及必需参数。')
        return yushang_parts, yushang_host, None
    try:
        yushang_ip = ipaddress.ip_address(yushang_host)
    except ValueError:
        yushang_labels = yushang_host.split('.')
        if (len(yushang_host) > 253 or len(yushang_labels) < 2 or
                not all(_YUSHANG_LABEL.fullmatch(yushang_label) for yushang_label in yushang_labels) or
                not re.fullmatch(r'[a-z][a-z0-9-]*', yushang_labels[-1]) or
                re.fullmatch(r'0x[0-9a-f]+', yushang_labels[-1]) or yushang_labels[-1] in _YUSHANG_LOCAL_TLDS):
            raise _YushangUnsafeAddress('自定义地址需要公开域名或公网 IP。') from None
        yushang_ip = None
    else:
        if not _yushang_public_ip(yushang_ip):
            raise _YushangUnsafeAddress('自定义地址需要公开域名或公网 IP。')
    return yushang_parts, yushang_host, yushang_ip


def yushang_validate(yushang_platform: str, yushang_url: str) -> str:
    """Return the original address on syntactic validation; never resolve DNS here."""
    _yushang_endpoint(yushang_platform, yushang_url)
    return yushang_url


# Rendering is intentionally plaintext on all three robot platforms. Remove
# both public URLs and internal citation URLs, including citations using test IDs.
_YUSHANG_CITATION = re.compile(r'\[来源([0-9]{1,3})\][ \t]*\([ \t]*news:[^\n)]*\)', re.I)
_YUSHANG_LINK_OPEN = re.compile(r'(?:!?\[(?:[^\[\]\n]|\[[^\[\]\n]{0,240}\]){0,240})?\][ \t]*\(')
_YUSHANG_LINK_DEF = re.compile(r'^[ \t]*\[[^\]\n]{1,180}\]:[ \t]*(?:\n[ \t]+)?[^\n]*', re.M)
_YUSHANG_REF = re.compile(r'\[\[[^\[\]\n]{0,512}\]\]|\[[^\[\]\n]{0,180}\][ \t]*\[[^\[\]\n]{0,180}\]|\[(?:ref[: ]+|R(?=\d)|N(?=\d))[^\[\]\n]{0,512}\]', re.I)
_YUSHANG_MENTION = re.compile(r'<at(?=[\s>])[^>]*>[^<]*</at\s*>|<!(?:all|channel|everyone|here)\b[^>]*>|<[@!][^>\n]*>|@[^\s@<>《》（）。，；：！？、,;!?]{0,128}|@(?!\w)', re.I)
_YUSHANG_URL_TEXT = re.compile(
    r'(?:(?<![a-z0-9_])(?:https?|ftp|file|data|javascript|mailto|tel|news|article|story|signal|antitone|vscode|source|ref)\s*:'
    r'|(?<![a-z0-9_])(?://|/(?:v1|admin|docs)(?:/|(?=\s|$)))|(?<![a-z0-9_])www\.'
    r'|(?<![a-z0-9_.])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?![a-z0-9_])'
    r'|(?<![a-z0-9_.])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?![a-z0-9_]))[^\s<>《》（）。，；！？、]*', re.I)
_YUSHANG_INTERNAL_ID = re.compile(r'\b(?:rss-[0-9a-f]{64}|att_[0-9a-f]{64}|sk-[A-Za-z0-9._-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})\b', re.I)


def _yushang_strip_links(yushang_text: str) -> str:
    yushang_output = []
    yushang_pos = 0
    while (yushang_match := _YUSHANG_LINK_OPEN.search(yushang_text, yushang_pos)) is not None:
        yushang_output.extend((yushang_text[yushang_pos:yushang_match.start()], '〔链接省略〕'))
        yushang_pos = yushang_match.end()
        # Parentheses in destinations are common. Strip balanced links and
        # discard the rest of a malformed link line, including a soft break
        # immediately after the opening parenthesis.
        while yushang_text[yushang_pos:yushang_pos + 1] in (' ', '\t'):
            yushang_pos += 1
        if yushang_text[yushang_pos:yushang_pos + 1] == '\n':
            yushang_pos += 1
        yushang_depth = 1
        while yushang_pos < len(yushang_text) and yushang_text[yushang_pos] != '\n':
            yushang_char = yushang_text[yushang_pos]
            yushang_pos += 1
            if yushang_char == '(':
                yushang_depth += 1
            elif yushang_char == ')':
                yushang_depth -= 1
                if yushang_depth == 0:
                    break
    yushang_output.append(yushang_text[yushang_pos:])
    return ''.join(yushang_output)


def _yushang_clip(yushang_text: str, yushang_limit: int) -> str:
    yushang_data = yushang_text.encode('utf-8')
    if len(yushang_data) <= yushang_limit:
        return yushang_text
    return yushang_data[:yushang_limit - 3].decode('utf-8', 'ignore').rstrip() + '…'


def _yushang_plain(yushang_text: str) -> str:
    if not isinstance(yushang_text, str) or len(yushang_text) > _YUSHANG_INPUT_LIMIT:
        raise ValueError('推送内容为空或超出长度限制。')
    # Unescape before looking for mentions, links, HTML and controls. A second
    # pass handles common doubly encoded text from syndicated feeds.
    yushang_text = unicodedata.normalize('NFKC', html.unescape(html.unescape(yushang_text)))
    yushang_text = yushang_text.replace('\r\n', '\n').replace('\r', '\n').replace('\u2028', '\n').replace('\u2029', '\n')
    yushang_text = ''.join(yushang_ch if yushang_ch != '\t' else ' ' for yushang_ch in yushang_text
                           if yushang_ch in '\n\t' or not unicodedata.category(yushang_ch).startswith('C'))
    yushang_text = re.sub(r'\\([!"#$%&\'()*+,\-./:;<=>?@\[\]\\^_`{|}~])', r'\1', yushang_text)
    yushang_text = _YUSHANG_CITATION.sub(r'〔来源\1〕', yushang_text)
    yushang_text = _YUSHANG_LINK_DEF.sub('〔链接省略〕', yushang_text)
    yushang_text = _yushang_strip_links(yushang_text)
    yushang_text = _YUSHANG_REF.sub('〔引用省略〕', yushang_text)
    yushang_text = _YUSHANG_URL_TEXT.sub('〔链接省略〕', yushang_text)
    yushang_text = _YUSHANG_MENTION.sub('〔提及省略〕', yushang_text)
    yushang_text = _YUSHANG_INTERNAL_ID.sub('〔标识省略〕', yushang_text)
    yushang_text = re.sub(r'<[^<>\n]*>', ' ', yushang_text).translate(str.maketrans({'@': ' ', '<': ' ', '>': ' '}))
    yushang_text = '\n'.join(re.sub(r'^[ \t]{0,3}(?:#{1,6}|[-*+])[ \t]+', '', yushang_line).strip()
                             for yushang_line in yushang_text.splitlines())
    return re.sub(r'\n{3,}', '\n\n', yushang_text).strip()


def _yushang_payload(yushang_platform: str, yushang_kind: str, yushang_title: str, yushang_body: str,
                     yushang_event_id: str) -> tuple[bytes, dict]:
    if (not isinstance(yushang_event_id, str) or not _YUSHANG_EVENT.fullmatch(yushang_event_id) or
            not isinstance(yushang_kind, str) or not _YUSHANG_KIND.fullmatch(yushang_kind)):
        raise ValueError('推送事件标识或类型无效。')
    yushang_title = _yushang_clip(' '.join(_yushang_plain(yushang_title).split()), 256)
    yushang_body = _yushang_plain(yushang_body)
    if not yushang_title and not yushang_body:
        raise ValueError('推送内容为空。')
    yushang_headers = {'Content-Type': 'application/json; charset=utf-8', 'Accept': 'application/json',
                       'Accept-Encoding': 'identity', 'Connection': 'close'}
    if yushang_platform == 'custom':
        yushang_headers['Idempotency-Key'] = yushang_event_id
        yushang_document = {'event_id': yushang_event_id, 'kind': yushang_kind,
                            'title': yushang_title, 'body': _yushang_clip(yushang_body, 12 * 1024)}
    else:
        # Use the smallest official platform's allowance (WeCom text: 2048 UTF-8 bytes).
        yushang_text = _yushang_clip('\n\n'.join(filter(None, (yushang_title, yushang_body))), 2048)
        if yushang_platform == 'feishu':
            yushang_document = {'msg_type': 'text', 'content': {'text': yushang_text}}
        else:
            yushang_document = {'msgtype': 'text', 'text': {'content': yushang_text}}
    yushang_encoded = json.dumps(yushang_document, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(yushang_encoded) > _YUSHANG_SEND_LIMIT:
        raise ValueError('推送内容超出长度限制。')
    return yushang_encoded, yushang_headers


def _yushang_remaining(yushang_deadline: float) -> float:
    yushang_left = yushang_deadline - time.monotonic()
    if yushang_left <= 0:
        raise TimeoutError()
    return yushang_left


def _yushang_lookup(yushang_host: str, yushang_deadline: float):
    # getaddrinfo has no portable timeout. Cap concurrent resolver calls even
    # if libc hangs and the waiting delivery has already returned.
    if not _YUSHANG_DNS_SLOTS.acquire(blocking=False):
        raise TimeoutError()
    yushang_result = queue.Queue(maxsize=1)

    def yushang_resolve():
        try:
            yushang_records = socket.getaddrinfo(yushang_host + '.', 443, socket.AF_UNSPEC, socket.SOCK_STREAM,
                                                  socket.IPPROTO_TCP)
            yushang_result.put((yushang_records, None))
        except (OSError, ValueError) as yushang_error:
            yushang_result.put((None, yushang_error))
        finally:
            _YUSHANG_DNS_SLOTS.release()

    try:
        threading.Thread(target=yushang_resolve, name='yushang-webhook-dns', daemon=True).start()
    except RuntimeError:
        _YUSHANG_DNS_SLOTS.release()
        raise TimeoutError() from None
    try:
        yushang_records, yushang_error = yushang_result.get(timeout=_yushang_remaining(yushang_deadline))
    except queue.Empty:
        raise TimeoutError() from None
    if yushang_error is not None:
        raise yushang_error
    return yushang_records


def _yushang_addresses(yushang_host: str, yushang_ip, yushang_deadline: float) -> list:
    if yushang_ip is not None:
        if yushang_ip.version == 4:
            return [(socket.AF_INET, (str(yushang_ip), 443))]
        return [(socket.AF_INET6, (str(yushang_ip), 443, 0, 0))]
    yushang_valid = []
    for yushang_family, _, _, _, yushang_sockaddr in _yushang_lookup(yushang_host, yushang_deadline):
        yushang_address = ipaddress.ip_address(yushang_sockaddr[0])
        yushang_is_v4 = yushang_address.version == 4
        if (yushang_family != (socket.AF_INET if yushang_is_v4 else socket.AF_INET6) or
                yushang_sockaddr[1:] != ((443,) if yushang_is_v4 else (443, 0, 0)) or
                getattr(yushang_address, 'scope_id', None) is not None or not _yushang_public_ip(yushang_address)):
            raise _YushangUnsafeAddress('目标解析到非公开地址。')
        # Connect only to a canonical numeric address; never re-resolve the host.
        yushang_pinned = (yushang_family, (str(yushang_address), *yushang_sockaddr[1:]))
        if len(yushang_valid) < 8 and yushang_pinned not in yushang_valid:
            yushang_valid.append(yushang_pinned)
    if not yushang_valid:
        raise _YushangUnsafeAddress('目标没有可用的公开地址。')
    return yushang_valid


class _YushangHeaderReader:
    def __init__(self, yushang_source):
        self.yushang_source = yushang_source
        self.yushang_remaining = _YUSHANG_HEADER_LIMIT

    def readline(self, yushang_size=-1):
        yushang_limit = self.yushang_remaining + 1
        yushang_line = self.yushang_source.readline(min(yushang_size, yushang_limit) if yushang_size >= 0 else yushang_limit)
        self.yushang_remaining -= len(yushang_line)
        if self.yushang_remaining < 0:
            raise ValueError()  # Includes the status line and provisional response headers.
        return yushang_line


class _YushangResponse(http.client.HTTPResponse):
    def begin(self):
        yushang_source = self.fp
        self.fp = _YushangHeaderReader(yushang_source)
        try:
            super().begin()
        finally:
            self.fp = yushang_source


class _YushangConnection(http.client.HTTPSConnection):
    response_class = _YushangResponse

    def __init__(self, yushang_host, yushang_addresses, yushang_deadline):
        # Unlike create_default_context(), this never honors SSLKEYLOGFILE.
        yushang_context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        yushang_context.load_default_certs()
        super().__init__(yushang_host, 443, timeout=_yushang_remaining(yushang_deadline), context=yushang_context)
        self.yushang_addresses = yushang_addresses
        self.yushang_deadline = yushang_deadline
        self.yushang_context = yushang_context
        self.auto_open = False  # request() must not silently open a second connection.

    def connect(self):
        yushang_last_error = None
        for yushang_family, yushang_sockaddr in self.yushang_addresses:
            yushang_raw = socket.socket(yushang_family, socket.SOCK_STREAM, socket.IPPROTO_TCP)
            yushang_tls = None
            try:
                yushang_raw.settimeout(_yushang_remaining(self.yushang_deadline))
                yushang_raw.connect(yushang_sockaddr)
                yushang_raw.settimeout(_yushang_remaining(self.yushang_deadline))
                yushang_tls = self.yushang_context.wrap_socket(yushang_raw, server_hostname=self.host)
                yushang_tls.settimeout(_yushang_remaining(self.yushang_deadline))
                self.sock = yushang_tls
                return
            except ssl.SSLError:
                raise  # Do not fall back after a TLS/certificate failure.
            except OSError as yushang_error:
                yushang_last_error = yushang_error
            finally:
                if self.sock is None:
                    if yushang_tls is not None:
                        yushang_tls.close()
                    yushang_raw.close()
        raise yushang_last_error or OSError()


def _yushang_abort(yushang_socket):
    try:
        # Shut down the transport without clearing SSLSocket's TLS state while
        # another thread may still be entering sendall/read on the same object.
        socket.socket.shutdown(yushang_socket, socket.SHUT_RDWR)
    except OSError:
        pass


def _yushang_response_bytes(yushang_response, yushang_deadline: float) -> bytes:
    yushang_encoding = yushang_response.getheader('Content-Encoding', 'identity')
    if yushang_encoding.strip().lower() not in ('', 'identity'):
        raise ValueError()
    yushang_lengths = yushang_response.headers.get_all('Content-Length', [])
    yushang_transfer = yushang_response.headers.get_all('Transfer-Encoding', [])
    if (len(yushang_lengths) > 1 or (yushang_lengths and not re.fullmatch(r'[0-9]{1,16}', yushang_lengths[0].strip())) or
            (yushang_transfer and (len(yushang_transfer) != 1 or yushang_transfer[0].strip().lower() != 'chunked' or
                                  yushang_lengths)) or
            (yushang_response.length is not None and yushang_response.length > _YUSHANG_RESPONSE_LIMIT)):
        raise ValueError()  # No ambiguous response framing or compressed bodies.
    yushang_data = bytearray()
    while len(yushang_data) <= _YUSHANG_RESPONSE_LIMIT:
        _yushang_remaining(yushang_deadline)
        yushang_chunk = yushang_response.read1(_YUSHANG_RESPONSE_LIMIT + 1 - len(yushang_data))
        if not yushang_chunk:
            if yushang_response.length not in (None, 0):
                raise ValueError()  # Declared body was cut off.
            return bytes(yushang_data)
        yushang_data.extend(yushang_chunk)
    raise ValueError()


def _yushang_unique(yushang_pairs):
    yushang_result = {}
    for yushang_key, yushang_value in yushang_pairs:
        if yushang_key in yushang_result:
            raise ValueError()
        yushang_result[yushang_key] = yushang_value
    return yushang_result


def _yushang_invalid_constant(_yushang_value):
    raise ValueError()


def _yushang_business(yushang_platform: str, yushang_raw: bytes) -> tuple[str, str]:
    yushang_rejected = ('failed', '接收方明确拒绝消息，请检查通道配置。')
    if yushang_platform == 'custom':
        if not yushang_raw or not yushang_raw.lstrip().startswith((b'{', b'[', b'\xef\xbb\xbf')):
            if yushang_raw.strip().lower() in (b'false', b'error', b'failed', b'failure', b'rejected'):
                return yushang_rejected
            return _YUSHANG_SENT
    try:
        yushang_data = json.loads(yushang_raw.decode('utf-8-sig'), object_pairs_hook=_yushang_unique,
                                  parse_constant=_yushang_invalid_constant)
    except (ValueError, RecursionError):
        return _YUSHANG_UNKNOWN
    if yushang_platform == 'custom':
        if isinstance(yushang_data, dict):
            yushang_code = yushang_data.get('code')
            yushang_status = yushang_data.get('status')
            if (any(yushang_data.get(yushang_key) is False for yushang_key in ('accepted', 'ok', 'success')) or
                    bool(yushang_data.get('error')) or
                    (isinstance(yushang_status, str) and yushang_status.lower() in ('error', 'fail', 'failed', 'failure', 'rejected')) or
                    any(type(yushang_data.get(yushang_key)) is int and yushang_data[yushang_key] != 0
                        for yushang_key in ('errcode', 'StatusCode')) or
                    (type(yushang_code) is int and yushang_code != 0 and not 200 <= yushang_code < 300)):
                return yushang_rejected
        return _YUSHANG_SENT
    if not isinstance(yushang_data, dict):
        return _YUSHANG_UNKNOWN
    yushang_keys = ('code', 'StatusCode') if yushang_platform == 'feishu' else ('errcode',)
    yushang_codes = [yushang_data[yushang_key] for yushang_key in yushang_keys if yushang_key in yushang_data]
    if (not yushang_codes or any(type(yushang_code) is not int or yushang_code != yushang_codes[0]
                                 for yushang_code in yushang_codes)):
        return _YUSHANG_UNKNOWN
    yushang_code = yushang_codes[0]
    if yushang_code == 0:
        return _YUSHANG_SENT
    if yushang_code in _YUSHANG_LIMITED[yushang_platform]:
        return _YUSHANG_RATE_LIMIT
    if yushang_code in _YUSHANG_REJECTED[yushang_platform]:
        return yushang_rejected
    return _YUSHANG_UNKNOWN


def yushang_deliver(yushang_platform: str, yushang_url: str, yushang_kind: str, yushang_title: str,
                    yushang_body: str, yushang_event_id: str) -> tuple[str, str]:
    """POST once; never follow redirects, use proxies or echo remote data."""
    try:
        yushang_parts, yushang_host, yushang_ip = _yushang_endpoint(yushang_platform, yushang_url)
        yushang_payload, yushang_headers = _yushang_payload(yushang_platform, yushang_kind, yushang_title,
                                                           yushang_body, yushang_event_id)
    except ValueError:
        return 'failed', '推送平台、地址或消息内容无效。'
    yushang_deadline = time.monotonic() + _YUSHANG_TIMEOUT
    try:
        yushang_addresses = _yushang_addresses(yushang_host, yushang_ip, yushang_deadline)
    except socket.gaierror as yushang_error:
        if yushang_error.errno == socket.EAI_AGAIN:
            return _YUSHANG_CONNECT_RETRY
        return 'failed', '目标域名未解析到可用地址。'
    except OSError:
        return _YUSHANG_CONNECT_RETRY
    except ValueError:
        return 'failed', '目标未解析到可用的公开地址。'
    yushang_conn = None
    yushang_timer = None
    yushang_attempted = False
    try:
        yushang_conn = _YushangConnection(yushang_host, yushang_addresses, yushang_deadline)
        yushang_conn.connect()  # No application bytes before this succeeds.
        yushang_target = yushang_parts.path or '/'
        if '?' in yushang_url:
            yushang_target += '?' + yushang_parts.query
        # Enforce a wall-clock deadline even for slow headers or a drip-fed
        # body. The watchdog shuts down the pinned TLS socket, not a new host.
        yushang_timer = threading.Timer(_yushang_remaining(yushang_deadline), _yushang_abort, (yushang_conn.sock,))
        yushang_timer.daemon = True
        yushang_timer.start()
        _yushang_remaining(yushang_deadline)
        yushang_attempted = True
        yushang_conn.request('POST', yushang_target, body=yushang_payload, headers=yushang_headers)
        with yushang_conn.getresponse() as yushang_response:
            _yushang_remaining(yushang_deadline)
            yushang_status = yushang_response.status
            if yushang_status == 429:
                return _YUSHANG_RATE_LIMIT
            if yushang_status in _YUSHANG_HTTP_REJECTED:
                return 'failed', '接收方明确拒绝请求，请检查通道配置。'
            if not 200 <= yushang_status < 300:
                return _YUSHANG_UNKNOWN
            return _yushang_business(yushang_platform, _yushang_response_bytes(yushang_response, yushang_deadline))
    except ssl.SSLError:
        return _YUSHANG_UNKNOWN if yushang_attempted else ('failed', '目标的 TLS 连接或证书校验失败。')
    except OSError as yushang_error:
        if yushang_attempted:
            return _YUSHANG_UNKNOWN
        if yushang_error.errno in (errno.EACCES, errno.EPERM):
            return 'failed', '本机网络策略阻止了目标连接。'
        return _YUSHANG_CONNECT_RETRY
    except (http.client.HTTPException, ValueError, RuntimeError):
        return _YUSHANG_UNKNOWN if yushang_attempted else ('failed', '未能建立推送请求。')
    finally:
        if yushang_timer is not None:
            yushang_timer.cancel()
        if yushang_conn is not None:
            yushang_conn.close()

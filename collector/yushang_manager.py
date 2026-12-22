"""Manage the loopback collector in a per-user data directory (stdlib only)."""
from __future__ import annotations

import argparse
from contextlib import contextmanager, nullcontext
import errno
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import urlsplit, urlunsplit

# An isolated worker ignores PYTHONPATH and does not automatically load siblings.
if sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from yushang_collector import YushangServer, YushangSource, yushang_init_db, channel_sources
from yushang_china import YUSHANG_CHANNELS
from yushang_packs import (YUSHANG_PACK_INPUT_LIMIT, YushangPackError, yushang_pack_digest, yushang_pack_id,
                           yushang_pack_plan, yushang_pack_record, yushang_pack_source, yushang_read_pack)
from yushang_rss import yushang_http_url

_YUSHANG_HOST = "127.0.0.1"
_YUSHANG_MAX_SOURCES = 32
_YUSHANG_MAX_DEFAULT_SOURCES = _YUSHANG_MAX_SOURCES - 1  # Leave space for a manual subscription.
_YUSHANG_DEFAULT_FEEDS = Path(__file__).resolve().with_name("default-feeds.json")
_YUSHANG_MISSING_SETTINGS = object()
_YUSHANG_MAX_URL = 2048
_YUSHANG_MAX_INPUT = 16384
_YUSHANG_MAX_STORE = 512 * 1024
_YUSHANG_START_TIMEOUT = 3.0
_YUSHANG_STOP_TIMEOUT = 3.0
_YUSHANG_LOCK_TIMEOUT = 8.0
_YUSHANG_POLL_SECONDS = 300
_YUSHANG_TICK = 0.12
_YUSHANG_STATE_DIR = ".yushang-manager"
_YUSHANG_GENERATION = re.compile(r"[a-f0-9]{32}\Z")
_YUSHANG_DNS_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\Z", re.I | re.ASCII)
_YUSHANG_TS = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z\Z")


class YushangManagerError(ValueError):
    """A bounded, user-facing error; no local paths or secrets in messages."""


def _yushang_feed_url(yushang_value: str) -> bool:
    if (not isinstance(yushang_value, str) or len(yushang_value) > _YUSHANG_MAX_URL or
            re.search(r"[^\x21-\x7e]|[<>\"{}|^`#]|%(?![0-9a-fA-F]{2})", yushang_value) or
            not yushang_http_url(yushang_value)):
        return False
    yushang_parts = urlsplit(yushang_value)
    yushang_host = yushang_parts.hostname
    if yushang_parts.netloc.startswith("["):
        # Reject malformed authority tails and scoped IPv6 literals.
        if not re.fullmatch(r"\[[0-9a-fA-F:.]+\](?::[0-9]{1,5})?", yushang_parts.netloc):
            return False
        try:
            ipaddress.IPv6Address(yushang_host)
        except ValueError:
            return False
    else:
        if not re.fullmatch(r"[^:]+(?::[0-9]{1,5})?", yushang_parts.netloc) or len(yushang_host) > 253:
            return False
        if not all(_YUSHANG_DNS_LABEL.fullmatch(yushang_label) for yushang_label in yushang_host.rstrip(".").split(".")):
            return False
        if yushang_host.endswith(".."):
            return False
    return True


def _yushang_source(yushang_entry) -> dict:
    if not isinstance(yushang_entry, dict) or set(yushang_entry) != {"name", "url"}:
        raise YushangManagerError("source must contain only name and url")
    yushang_name, yushang_url = yushang_entry["name"], yushang_entry["url"]
    if (not isinstance(yushang_name, str) or len(yushang_name) > 160 or
            not yushang_name.strip() or not yushang_name.isprintable()):
        raise YushangManagerError("name must be printable and 1–160 characters")
    if not _yushang_feed_url(yushang_url):
        raise YushangManagerError("url must be an HTTP(S) feed URL without credentials or fragments (max 2048 characters)")
    if yushang_name.strip() in {v['name'] for v in YUSHANG_CHANNELS.values()}:
        raise YushangManagerError('reserved domestic channel name')
    return {"name": yushang_name.strip(), "url": yushang_url}


def _yushang_url_identity(yushang_url: str) -> str:
    yushang_parts = urlsplit(yushang_url)
    yushang_host = yushang_parts.hostname.rstrip(".")
    if ":" in yushang_host:
        yushang_host = f"[{ipaddress.IPv6Address(yushang_host).compressed}]"
    yushang_port = yushang_parts.port
    if yushang_port and yushang_port != {"https": 443, "http": 80}[yushang_parts.scheme]:
        yushang_host += f":{yushang_port}"
    return urlunsplit((yushang_parts.scheme, yushang_host, yushang_parts.path or "/", yushang_parts.query, ""))


def _yushang_pairs(yushang_pairs_list):
    yushang_result = {}
    for yushang_key, yushang_value in yushang_pairs_list:
        if yushang_key in yushang_result:
            raise YushangManagerError("JSON must not repeat keys")
        yushang_result[yushang_key] = yushang_value
    return yushang_result


def _yushang_decode(yushang_data: bytes, yushang_limit: int):
    if len(yushang_data) > yushang_limit:
        raise YushangManagerError("JSON exceeds size limit")
    try:
        return json.loads(yushang_data.decode("utf-8"), object_pairs_hook=_yushang_pairs)
    except YushangManagerError:
        raise
    except (ValueError, RecursionError) as yushang_exc:
        raise YushangManagerError("invalid JSON") from yushang_exc


def _yushang_local_item(yushang_stat, *, yushang_dir: bool, yushang_private: bool = True,
                        yushang_bundled: bool = False):
    yushang_check = stat.S_ISDIR if yushang_dir else stat.S_ISREG
    if (not yushang_check(yushang_stat.st_mode) or
            getattr(yushang_stat, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0) or
            (not yushang_dir and yushang_stat.st_nlink != 1)):
        raise YushangManagerError("managed storage must not use links or special files")
    if not yushang_bundled and hasattr(os, "geteuid"):
        if yushang_stat.st_uid != os.geteuid() or (yushang_stat.st_mode & (0o077 if yushang_private else 0o022)):
            raise YushangManagerError("managed storage requires a private directory owned by the current user")


def _yushang_windows_private_root(yushang_path: Path) -> None:
    """Set and verify the owner/SYSTEM DACL even on Python 3.10–3.12."""
    import ctypes as _yushang_ct
    from ctypes import wintypes as _yushang_win

    class _YushangSecurityAttributes(_yushang_ct.Structure):
        _fields_ = [("nLength", _yushang_win.DWORD), ("lpSecurityDescriptor", _yushang_ct.c_void_p),
                    ("bInheritHandle", _yushang_win.BOOL)]

    class _YushangACL(_yushang_ct.Structure):
        _fields_ = [("yushang_revision", _yushang_ct.c_ubyte), ("yushang_padding", _yushang_ct.c_ubyte),
                    ("yushang_size", _yushang_win.WORD), ("yushang_count", _yushang_win.WORD),
                    ("yushang_reserved", _yushang_win.WORD)]

    yushang_kernel = _yushang_ct.WinDLL("kernel32", use_last_error=True)
    yushang_advapi = _yushang_ct.WinDLL("advapi32", use_last_error=True)
    yushang_ptr = _yushang_ct.c_void_p
    yushang_pptr = _yushang_ct.POINTER(yushang_ptr)
    yushang_dword = _yushang_win.DWORD
    yushang_bool = _yushang_win.BOOL
    yushang_word = _yushang_win.WORD
    yushang_text = _yushang_win.LPCWSTR
    yushang_handle = _yushang_win.HANDLE

    def _yushang_api(yushang_lib, yushang_name, yushang_result, *yushang_args):
        yushang_func = getattr(yushang_lib, yushang_name)
        yushang_func.argtypes = yushang_args
        yushang_func.restype = yushang_result
        return yushang_func

    yushang_current = _yushang_api(yushang_kernel, "GetCurrentProcess", yushang_handle)
    yushang_close = _yushang_api(yushang_kernel, "CloseHandle", yushang_bool, yushang_handle)
    yushang_free = _yushang_api(yushang_kernel, "LocalFree", yushang_ptr, yushang_ptr)
    yushang_create_dir = _yushang_api(yushang_kernel, "CreateDirectoryW", yushang_bool,
                                      yushang_text, _yushang_ct.POINTER(_YushangSecurityAttributes))
    yushang_token_open = _yushang_api(yushang_advapi, "OpenProcessToken", yushang_bool, yushang_handle, yushang_dword,
                                     _yushang_ct.POINTER(yushang_handle))
    yushang_token_info = _yushang_api(yushang_advapi, "GetTokenInformation", yushang_bool, yushang_handle, _yushang_ct.c_int,
                                     yushang_ptr, yushang_dword, _yushang_ct.POINTER(yushang_dword))
    yushang_sid_string = _yushang_api(yushang_advapi, "ConvertSidToStringSidW", yushang_bool, yushang_ptr, yushang_pptr)
    yushang_get_descriptor = _yushang_api(yushang_advapi, "GetNamedSecurityInfoW", yushang_dword,
                                         yushang_text, _yushang_ct.c_int, yushang_dword, yushang_pptr, yushang_pptr,
                                         yushang_pptr, yushang_pptr, yushang_pptr)
    yushang_make_descriptor = _yushang_api(yushang_advapi, "ConvertStringSecurityDescriptorToSecurityDescriptorW",
                                          yushang_bool, yushang_text, yushang_dword, yushang_pptr, _yushang_ct.POINTER(yushang_dword))
    yushang_get_control = _yushang_api(yushang_advapi, "GetSecurityDescriptorControl", yushang_bool,
                                      yushang_ptr, _yushang_ct.POINTER(yushang_word), _yushang_ct.POINTER(yushang_dword))
    yushang_get_acl = _yushang_api(yushang_advapi, "GetSecurityDescriptorDacl", yushang_bool,
                                  yushang_ptr, _yushang_ct.POINTER(yushang_bool), yushang_pptr, _yushang_ct.POINTER(yushang_bool))
    yushang_get_ace = _yushang_api(yushang_advapi, "GetAce", yushang_bool, yushang_ptr, yushang_dword, yushang_pptr)
    yushang_sid_equal = _yushang_api(yushang_advapi, "EqualSid", yushang_bool, yushang_ptr, yushang_ptr)

    def _yushang_checked(yushang_success):
        if not yushang_success:
            raise _yushang_ct.WinError(_yushang_ct.get_last_error())

    def _yushang_aces(yushang_acl):
        yushang_count = _YushangACL.from_address(yushang_acl.value).yushang_count
        if yushang_count != 2:
            return None
        yushang_aces = []
        for yushang_index in range(yushang_count):
            yushang_ace = yushang_ptr()
            _yushang_checked(yushang_get_ace(yushang_acl, yushang_index, _yushang_ct.byref(yushang_ace)))
            yushang_size = yushang_word.from_address(yushang_ace.value + 2).value
            yushang_aces.append(_yushang_ct.string_at(yushang_ace, yushang_size))
        return sorted(yushang_aces)

    yushang_token = yushang_handle()
    _yushang_checked(yushang_token_open(yushang_current(), 0x0008, _yushang_ct.byref(yushang_token)))  # TOKEN_QUERY
    try:
        yushang_buf_size = yushang_dword()
        yushang_token_info(yushang_token, 1, None, 0, _yushang_ct.byref(yushang_buf_size))  # TokenUser
        if not 0 < yushang_buf_size.value <= 4096:
            raise ValueError("could not read current Windows user")
        yushang_buffer = _yushang_ct.create_string_buffer(yushang_buf_size.value)
        _yushang_checked(yushang_token_info(yushang_token, 1, yushang_buffer, yushang_buf_size,
                                            _yushang_ct.byref(yushang_buf_size)))
    finally:
        yushang_close(yushang_token)
    yushang_user_sid = yushang_ptr.from_buffer(yushang_buffer)  # TOKEN_USER starts with its SID pointer.
    yushang_sid_text = yushang_ptr()
    _yushang_checked(yushang_sid_string(yushang_user_sid, _yushang_ct.byref(yushang_sid_text)))
    try:
        yushang_sid = _yushang_ct.wstring_at(yushang_sid_text)
    finally:
        yushang_free(yushang_sid_text)

    # Protected DACL: inherit to children, but not from the enclosing directory.
    yushang_expected = yushang_ptr()
    yushang_sddl = f"O:{yushang_sid}D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;{yushang_sid})"
    _yushang_checked(yushang_make_descriptor(yushang_sddl, 1, _yushang_ct.byref(yushang_expected), None))
    try:
        yushang_attrs = _YushangSecurityAttributes(_yushang_ct.sizeof(_YushangSecurityAttributes), yushang_expected, False)
        if not yushang_create_dir(str(yushang_path), _yushang_ct.byref(yushang_attrs)):
            yushang_error = _yushang_ct.get_last_error()
            if yushang_error != 183:  # ERROR_ALREADY_EXISTS
                raise _yushang_ct.WinError(yushang_error)
        yushang_stat = yushang_path.lstat()
        if (not stat.S_ISDIR(yushang_stat.st_mode) or
                yushang_stat.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            raise ValueError("managed Windows storage must be a non-reparse directory")
        yushang_owner, yushang_acl, yushang_actual = yushang_ptr(), yushang_ptr(), yushang_ptr()
        yushang_error = yushang_get_descriptor(str(yushang_path), 1, 0x0005, _yushang_ct.byref(yushang_owner), None,
                                              _yushang_ct.byref(yushang_acl), None, _yushang_ct.byref(yushang_actual))
        if yushang_error:
            raise _yushang_ct.WinError(yushang_error)
        try:
            yushang_control, yushang_revision = yushang_word(), yushang_dword()
            _yushang_checked(yushang_get_control(yushang_actual, _yushang_ct.byref(yushang_control),
                                                 _yushang_ct.byref(yushang_revision)))
            yushang_has_acl, yushang_default_acl, yushang_expected_acl = yushang_bool(), yushang_bool(), yushang_ptr()
            _yushang_checked(yushang_get_acl(yushang_expected, _yushang_ct.byref(yushang_has_acl),
                                             _yushang_ct.byref(yushang_expected_acl), _yushang_ct.byref(yushang_default_acl)))
            if (not yushang_owner or not yushang_acl or not yushang_control.value & 0x1000 or  # SE_DACL_PROTECTED
                    not yushang_sid_equal(yushang_owner, yushang_user_sid) or
                    _yushang_aces(yushang_acl) != _yushang_aces(yushang_expected_acl)):
                raise ValueError("managed Windows storage must grant access only to the current user and SYSTEM")
        finally:
            yushang_free(yushang_actual)
    finally:
        yushang_free(yushang_expected)


def _yushang_storage(yushang_data_dir: Path) -> Path:
    yushang_data_dir = yushang_data_dir.expanduser().absolute()
    yushang_data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    _yushang_local_item(yushang_data_dir.lstat(), yushang_dir=True, yushang_private=False)
    yushang_root = yushang_data_dir.resolve() / _YUSHANG_STATE_DIR
    if os.name == "nt":
        _yushang_windows_private_root(yushang_root)
    else:
        yushang_root.mkdir(mode=0o700, exist_ok=True)
    _yushang_local_item(yushang_root.lstat(), yushang_dir=True)
    return yushang_root


def _yushang_file(yushang_path: Path, yushang_flags: int, *, yushang_bundled: bool = False):
    # lstat is also needed on platforms without O_NOFOLLOW (e.g. Windows).
    try:
        _yushang_local_item(yushang_path.lstat(), yushang_dir=False, yushang_bundled=yushang_bundled)
    except FileNotFoundError:
        if not yushang_flags & os.O_CREAT:
            raise
    yushang_fd = os.open(yushang_path, yushang_flags | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0), 0o600)
    try:
        _yushang_local_item(os.fstat(yushang_fd), yushang_dir=False, yushang_bundled=yushang_bundled)
    except BaseException:
        os.close(yushang_fd)
        raise
    return yushang_fd


@contextmanager
def _yushang_lock(yushang_path: Path, yushang_timeout: float = 0):
    yushang_fd = _yushang_file(yushang_path, os.O_CREAT | os.O_RDWR)
    yushang_acquired = False
    try:
        if os.name == "nt":
            import msvcrt

            def _yushang_try():
                os.lseek(yushang_fd, 0, os.SEEK_SET)
                msvcrt.locking(yushang_fd, msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            def _yushang_try():
                fcntl.flock(yushang_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yushang_deadline = time.monotonic() + yushang_timeout
        while True:
            try:
                _yushang_try()
                yushang_acquired = True
                break
            except OSError as yushang_exc:
                if yushang_exc.errno not in {errno.EACCES, errno.EAGAIN, errno.EDEADLK, errno.EWOULDBLOCK}:
                    raise
                if time.monotonic() >= yushang_deadline:
                    break
                time.sleep(0.025)
        yield yushang_acquired
    finally:
        os.close(yushang_fd)


def _yushang_read(yushang_path: Path, yushang_default):
    try:
        yushang_fd = _yushang_file(yushang_path, os.O_RDONLY)
    except FileNotFoundError:
        return yushang_default
    with os.fdopen(yushang_fd, "rb") as yushang_stream:
        return _yushang_decode(yushang_stream.read(_YUSHANG_MAX_STORE + 1), _YUSHANG_MAX_STORE)


def _yushang_write(yushang_path: Path, yushang_value) -> None:
    yushang_data = json.dumps(yushang_value, ensure_ascii=True, separators=(",", ":")).encode()
    if len(yushang_data) > _YUSHANG_MAX_STORE:
        raise YushangManagerError("managed data exceeds size limit")
    try:
        _yushang_local_item(yushang_path.lstat(), yushang_dir=False)
    except FileNotFoundError:
        pass
    yushang_fd, yushang_tmp = tempfile.mkstemp(prefix=".write-", dir=yushang_path.parent)
    try:
        with os.fdopen(yushang_fd, "wb") as yushang_stream:
            yushang_stream.write(yushang_data)
            yushang_stream.flush()
            os.fsync(yushang_stream.fileno())
        # Windows can briefly deny replacement while the other process reads.
        for yushang_attempt in range(8):
            try:
                os.replace(yushang_tmp, yushang_path)
                break
            except PermissionError as yushang_exc:
                if (os.name != "nt" or getattr(yushang_exc, "winerror", None) not in (5, 32) or
                        yushang_attempt == 7):
                    raise
                time.sleep(0.015)
    finally:
        Path(yushang_tmp).unlink(missing_ok=True)


def _yushang_validate_config(yushang_settings, *, yushang_bundled: bool = False) -> dict:
    if (not isinstance(yushang_settings, dict) or "sources" not in yushang_settings or
            set(yushang_settings) - ({"sources"} if yushang_bundled else {"sources", "packs"}) or
            not isinstance(yushang_settings["sources"], list)):
        raise YushangManagerError("invalid managed sources file")
    yushang_max_sources = _YUSHANG_MAX_DEFAULT_SOURCES if yushang_bundled else _YUSHANG_MAX_SOURCES
    if len(yushang_settings["sources"]) > yushang_max_sources:
        raise YushangManagerError(f"at most {yushang_max_sources} sources are allowed")
    yushang_records = yushang_settings.get("packs", {})
    if (not isinstance(yushang_records, dict) or len(yushang_records) > yushang_max_sources or
            not all(yushang_pack_id(yushang_id) for yushang_id in yushang_records)):
        raise YushangManagerError("invalid managed pack records")
    yushang_sources = []
    try:
        yushang_records = {yushang_id: yushang_pack_record(yushang_record)
                           for yushang_id, yushang_record in yushang_records.items()}
        for yushang_entry in yushang_settings["sources"]:
            if not yushang_bundled and isinstance(yushang_entry, dict) and "pack_id" in yushang_entry:
                yushang_id = yushang_entry["pack_id"]
                if not yushang_pack_id(yushang_id) or yushang_id not in yushang_records:
                    raise YushangManagerError("invalid managed source owner")
                yushang_pack_fields = {yushang_key: yushang_value for yushang_key, yushang_value in yushang_entry.items()
                                       if yushang_key != "pack_id"}
                yushang_sources.append({**yushang_pack_source(yushang_pack_fields), "pack_id": yushang_id})
            else:
                yushang_sources.append(_yushang_source(yushang_entry))
    except YushangPackError as yushang_exc:
        raise YushangManagerError(f"invalid managed pack data: {yushang_exc}") from yushang_exc
    if set(yushang_records) != {yushang_entry["pack_id"] for yushang_entry in yushang_sources if "pack_id" in yushang_entry}:
        raise YushangManagerError("managed pack records must own at least one source")
    if (len({yushang_entry["name"] for yushang_entry in yushang_sources}) != len(yushang_sources) or
            len({_yushang_url_identity(yushang_entry["url"]) for yushang_entry in yushang_sources}) != len(yushang_sources)):
        raise YushangManagerError("managed source names and URLs must be unique")
    return {"sources": yushang_sources, "packs": yushang_records}


def _yushang_config_bytes(yushang_path: Path, *, yushang_bundled: bool = False) -> bytes:
    yushang_fd = _yushang_file(yushang_path, os.O_RDONLY, yushang_bundled=yushang_bundled)
    with os.fdopen(yushang_fd, "rb") as yushang_stream:
        return yushang_stream.read(_YUSHANG_MAX_STORE + 1)


def _yushang_settings(yushang_root: Path, *, yushang_initialize: bool = False,
                       yushang_preview_defaults: bool = False) -> tuple[dict, str]:
    yushang_path = yushang_root / "feeds.json"
    try:
        yushang_raw = _yushang_config_bytes(yushang_path)
    except FileNotFoundError:
        if not (yushang_initialize or yushang_preview_defaults):
            return {"sources": [], "packs": {}}, "missing"  # Worker never seeds or reads the bundled manifest.
    else:
        yushang_config = _yushang_validate_config(_yushang_decode(yushang_raw, _YUSHANG_MAX_STORE))
        return yushang_config, "local:" + hashlib.sha256(yushang_raw).hexdigest()

    # A first preview reads bundled defaults as the baseline without seeding feeds.json.
    try:
        yushang_raw = _yushang_config_bytes(_YUSHANG_DEFAULT_FEEDS, yushang_bundled=True)
        yushang_config = _yushang_validate_config(_yushang_decode(yushang_raw, _YUSHANG_MAX_STORE), yushang_bundled=True)
    except OSError as yushang_exc:
        raise YushangManagerError("could not read bundled default-feeds.json") from yushang_exc
    except YushangManagerError as yushang_exc:
        raise YushangManagerError(f"invalid bundled default-feeds.json: {yushang_exc}") from yushang_exc
    if yushang_initialize:
        try:
            _yushang_write(yushang_path, {"sources": yushang_config["sources"]})
        except OSError as yushang_exc:
            raise YushangManagerError("default sources could not be saved") from yushang_exc
    return yushang_config, "bundled:" + hashlib.sha256(yushang_raw).hexdigest()


def _channel_list(root):
    value = _yushang_read(root / 'channels.json', [])
    if (not isinstance(value,list) or len(value)>32 or
            any(not isinstance(k,str) or k not in YUSHANG_CHANNELS for k in value) or len(value)!=len(set(value))):
        raise YushangManagerError('invalid local channel configuration')
    return value


def _with_channels(root, result):
    selected = _channel_list(root)
    entries = [{'name':v['name']} for v in YUSHANG_CHANNELS.values()]
    health = _yushang_health(root, {'sources':entries, 'packs':{}})
    result['channels'] = [{'id':key,'name':v['name'],'url':v['url'], 'poll_seconds':v['poll_seconds'],
                           'enabled':key in selected, **(health.get(v['name'], {'status':'pending'})
                            if key in selected else {'status':'disabled'})} for key,v in YUSHANG_CHANNELS.items()]
    return result


def _set_channels(root, port, entry):
    if not isinstance(entry,dict) or set(entry)!={'channels'} or not isinstance(entry['channels'],list):
        raise YushangManagerError('expected channels list')
    keys=entry['channels']
    if (len(keys)>32 or any(not isinstance(k,str) or k not in YUSHANG_CHANNELS for k in keys)
            or len(set(keys))!=len(keys)):
        raise YushangManagerError('unknown or duplicate channel')
    with _yushang_lock(root / 'worker.lock') as idle:
        if not idle or not _yushang_no_pending_worker(root) or _yushang_port_busy(port):
            raise YushangManagerError('stop collector before changing channels')
        _yushang_write(root / 'channels.json',keys)


def _yushang_health_key(yushang_config: dict, yushang_source: dict) -> str | None:
    yushang_id = yushang_source.get("pack_id")
    if yushang_id is None:
        return None
    return yushang_id + ":" + yushang_config["packs"][yushang_id]["digest"]


def _yushang_health(yushang_root: Path, yushang_config: dict) -> dict:
    yushang_snapshot = _yushang_read(yushang_root / "health.json", {})
    if not isinstance(yushang_snapshot, dict):
        raise YushangManagerError("invalid managed health file")
    # Only project the fields the polling worker actually produces.
    yushang_safe = {}
    for yushang_source in yushang_config["sources"]:
        yushang_name = yushang_source["name"]
        yushang_entry = yushang_snapshot.get(yushang_name)
        if (not isinstance(yushang_entry, dict) or yushang_entry.get("status") not in ("pending", "ok", "error") or
                yushang_entry.get("pack_key") != _yushang_health_key(yushang_config, yushang_source)):
            continue
        yushang_result = {"status": yushang_entry["status"]}
        for yushang_key in ("inserted", "duplicates", "skipped"):
            yushang_value = yushang_entry.get(yushang_key)
            if type(yushang_value) is int and 0 <= yushang_value <= 4 * 1024 * 1024:
                yushang_result[yushang_key] = yushang_value
        for yushang_key in ("last_checked", "last_success", "latest_article"):
            yushang_value = yushang_entry.get(yushang_key)
            if isinstance(yushang_value, str) and _YUSHANG_TS.fullmatch(yushang_value):
                yushang_result[yushang_key] = yushang_value
        yushang_error = yushang_entry.get("error")
        if isinstance(yushang_error, str) and re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]{0,79}", yushang_error):
            yushang_result["error"] = yushang_error
        yushang_safe[yushang_name] = yushang_result
    return yushang_safe


def _yushang_exclusive_bind(yushang_sock):
    if os.name == "nt":
        yushang_sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    else:
        yushang_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)


class _YushangManagedServer(YushangServer):
    def server_bind(self):
        _yushang_exclusive_bind(self.socket)
        super().server_bind()

    allow_reuse_address = False


def _yushang_port_busy(yushang_port: int) -> bool:
    # Darwin can allow wildcard + specific listeners on the same port with SO_REUSEADDR.
    # Probe both, without contacting an existing listener or consuming any incoming data.
    for yushang_host in (_YUSHANG_HOST, '0.0.0.0'):
        with socket.socket() as yushang_sock:
            _yushang_exclusive_bind(yushang_sock)
            try:
                yushang_sock.bind((yushang_host, yushang_port))
                yushang_sock.listen(1)
            except OSError as yushang_exc:
                if yushang_exc.errno == errno.EADDRINUSE or (os.name == "nt" and getattr(yushang_exc, "winerror", None) in (10013, 10048)):
                    return True
                raise
    return False


def _yushang_ticket(yushang_root: Path) -> dict:
    yushang_value = _yushang_read(yushang_root / "ticket.json", {})
    if (not isinstance(yushang_value, dict) or (yushang_value and (
            set(yushang_value) != {"generation", "port"} or
            not isinstance(yushang_value["generation"], str) or
            not _YUSHANG_GENERATION.fullmatch(yushang_value["generation"]) or
            type(yushang_value["port"]) is not int or not 1 <= yushang_value["port"] <= 65535))):
        raise YushangManagerError("invalid managed launch ticket")
    return yushang_value


def _yushang_snapshot(yushang_root: Path, yushang_port: int) -> tuple[str, str | None]:
    # The lifetime lock, not a PID or an HTTP response, proves ownership.
    with _yushang_lock(yushang_root / "worker.lock") as yushang_idle:
        yushang_ticket = _yushang_ticket(yushang_root)
        yushang_phase = _yushang_read(yushang_root / "phase.json", {})
        if not isinstance(yushang_phase, dict):
            raise YushangManagerError("invalid managed process state")
        if not yushang_idle:
            if yushang_ticket.get("port") != yushang_port:
                if _yushang_port_busy(yushang_port):
                    return "external", "port already occupied; not managed here"
                return "error", "this data directory already has a worker on a different port"
            if yushang_phase.get("generation") == yushang_ticket.get("generation"):
                if yushang_phase.get("phase") == "ready":
                    return "running", None
                if yushang_phase.get("phase") == "stopping":
                    return "error", "collector is still stopping"
            return "error", "collector is not ready"
        if _yushang_port_busy(yushang_port):
            return "external", "port already occupied; not managed here"
        if (yushang_ticket.get("port") == yushang_port and
                yushang_phase.get("generation") == yushang_ticket.get("generation")):
            if yushang_phase.get("phase") == "failed":
                return "error", "collector failed to start or stopped unexpectedly"
            if yushang_phase.get("phase") == "ready":
                return "error", "collector exited unexpectedly"
        return "stopped", None


def _yushang_stop_requested(yushang_root: Path, yushang_generation: str) -> bool:
    return _yushang_read(yushang_root / "stop.json", None) == yushang_generation


def _yushang_db_files(yushang_db: Path) -> None:
    # Reject symlinks, hardlinks, and special files before handing paths to SQLite.
    for yushang_suffix in ("", "-journal", "-wal", "-shm"):
        try:
            _yushang_local_item(yushang_db.with_name(yushang_db.name + yushang_suffix).lstat(), yushang_dir=False)
        except FileNotFoundError:
            pass


def _yushang_worker(yushang_data_dir: Path, yushang_port: int, yushang_generation: str, *, supervised=False) -> int:
    if os.name != "nt":
        os.umask(0o077)
    yushang_root = _yushang_storage(yushang_data_dir)
    yushang_expected_ticket = {"generation": yushang_generation, "port": yushang_port}
    from yushang_supervisor import yushang_barrier, yushang_trial, yushang_managed, _YushangSupervisor
    from yushang_updates import YUSHANG_VERSION, _public_key
    yushang_db = yushang_root / 'news.sqlite3'
    yushang_testing = yushang_trial(yushang_db)
    if supervised and not (yushang_testing or yushang_managed(yushang_db)):
        return 1
    # The parent owns worker.lock across all versions, including shadow migrations.
    with (nullcontext(True) if supervised else _yushang_lock(yushang_root / "worker.lock", 1)) as yushang_owned:
        if not yushang_owned or (not yushang_testing and _yushang_ticket(yushang_root) != yushang_expected_ticket):
            return 1

        def _yushang_phase(yushang_phase):
            _yushang_write(yushang_root / "phase.json", {"generation": yushang_generation, "phase": yushang_phase})

        try:
            if not supervised and (_public_key() or (yushang_root/'releases'/'active.json').exists()):
                if not _public_key():raise ValueError('配套更新公钥不可用，无法回退到旧版本')
                args=argparse.Namespace(db=yushang_db, config=yushang_root/'feeds.json', versions_dir=yushang_root/'releases',
                                        port=yushang_port, generation=yushang_generation, local_only=False, start_paused=False, channel=[])
                return _YushangSupervisor(args,Path(__file__).resolve().parent).yushang_run()
            if _yushang_stop_requested(yushang_root, yushang_generation):
                _yushang_phase("stopped")
                return 0
            # Bind before opening or migrating the database so a port conflict never changes it.
            with _YushangManagedServer(yushang_port, yushang_db, [],lan=not yushang_testing) as yushang_server:
                _yushang_db_files(yushang_db)
                yushang_init_db(yushang_db)
                if supervised:yushang_barrier(yushang_db,YUSHANG_VERSION,yushang_server.server_port)
                yushang_commit_lock = threading.Lock()

                @contextmanager
                def _yushang_commit_guard():
                    with yushang_commit_lock:
                        yield not yushang_server.yushang_stop.is_set()

                yushang_pack_keys = {}

                def _yushang_save_health(yushang_value):
                    # A new version must not inherit health from a retired subscription.
                    try:
                        _yushang_write(yushang_root / "health.json", {
                            yushang_name: ({**yushang_status, "pack_key": yushang_pack_keys[yushang_name]}
                                           if yushang_name in yushang_pack_keys else yushang_status)
                            for yushang_name, yushang_status in yushang_value.items()})
                    except (OSError, ValueError):
                        pass

                yushang_config, _ = _yushang_settings(yushang_root)
                yushang_server.yushang_status.update(_yushang_health(yushang_root, yushang_config))
                yushang_server.yushang_commit_guard = _yushang_commit_guard
                yushang_server.yushang_health_update = _yushang_save_health
                yushang_local = channel_sources(_channel_list(yushang_root))
                yushang_server.yushang_status.update(_yushang_health(yushang_root, {
                    'sources': [{'name': item.yushang_name} for item in yushang_local], 'packs': {}}))
                yushang_server.timeout = _YUSHANG_TICK
                try:
                    if not _yushang_stop_requested(yushang_root, yushang_generation):
                        import yushang_collector
                        from yushang_admin import YushangAdmin
                        yushang_server.admin=YushangAdmin(yushang_server,yushang_collector,root=yushang_root,health_keys=yushang_pack_keys)
                        _yushang_phase("ready")
                    yushang_next_tick = 0.0
                    while not yushang_server.yushang_stop.is_set():
                        yushang_now = time.monotonic()
                        if yushang_now >= yushang_next_tick:
                            if _yushang_stop_requested(yushang_root, yushang_generation):
                                break
                            yushang_server.admin.sync_managed()
                            yushang_next_tick = yushang_now + _YUSHANG_TICK
                        yushang_server.handle_request()
                finally:
                    yushang_server.yushang_stop.set()
                    try:
                        _yushang_phase("stopping")
                    finally:
                        # Finish any transaction already in flight; a slow fetch may
                        # finish later but cannot begin another DB transaction.
                        with yushang_commit_lock:
                            pass
            _yushang_phase("stopped")
            return 0
        except Exception:
            _yushang_phase("failed")
            return 1


def _yushang_launch(yushang_data_dir: Path, yushang_root: Path, yushang_port: int,
                    yushang_generation: str) -> tuple[str, str | None]:
    yushang_command = [sys.executable, "-I", "-S", "-B", "-X", "utf8", str(Path(__file__).resolve()),
                       "--data-dir", str(yushang_data_dir.resolve()), "--port", str(yushang_port),
                       "--worker-generation", yushang_generation]
    # An isolated interpreter ignores import-path env; it also omits the script
    # directory, which is added explicitly by this script for its sibling module.
    yushang_kwargs = ({"creationflags": subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP}
                      if os.name == "nt" else {"start_new_session": True})
    yushang_child = subprocess.Popen(yushang_command, shell=False, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL, close_fds=True, **yushang_kwargs)
    yushang_deadline = time.monotonic() + _YUSHANG_START_TIMEOUT
    while time.monotonic() < yushang_deadline:
        if yushang_child.poll() is not None:
            yushang_state, yushang_message = _yushang_snapshot(yushang_root, yushang_port)
            return (("external", yushang_message) if yushang_state == "external" else
                    ("error", "collector failed to start"))
        with _yushang_lock(yushang_root / "worker.lock") as yushang_idle:
            if not yushang_idle:
                yushang_phase = _yushang_read(yushang_root / "phase.json", {})
                if yushang_phase == {"generation": yushang_generation, "phase": "ready"}:
                    return "running", None
        time.sleep(0.035)
    _yushang_write(yushang_root / "stop.json", yushang_generation)
    return "error", "collector did not become ready in time; cancellation requested"


def _yushang_stop(yushang_root: Path, yushang_port: int) -> tuple[str, str | None]:
    with _yushang_lock(yushang_root / "worker.lock") as yushang_idle:
        yushang_ticket = _yushang_ticket(yushang_root)
        if yushang_ticket.get("port") != yushang_port:
            yushang_ticket = {}
        if yushang_ticket:
            _yushang_write(yushang_root / "stop.json", yushang_ticket["generation"])
            if yushang_idle:
                # Also cancel an orphaned launch that has not taken its lease yet.
                _yushang_write(yushang_root / "phase.json", {"generation": yushang_ticket["generation"], "phase": "stopped"})
    if not yushang_ticket:
        return _yushang_snapshot(yushang_root, yushang_port)
    with _yushang_lock(yushang_root / "worker.lock", _YUSHANG_STOP_TIMEOUT) as yushang_idle:
        if not yushang_idle:
            return "error", "collector is still stopping"
    return _yushang_snapshot(yushang_root, yushang_port)


def _yushang_result(yushang_port: int | None, yushang_state: str, yushang_sources: list[dict],
                     yushang_message: str | None = None) -> dict:
    yushang_result = {"state": yushang_state, "address": f"http://{_YUSHANG_HOST}:{yushang_port}" if yushang_port else "",
                      "sources": yushang_sources}
    if yushang_message is not None:
        yushang_result["message"] = yushang_message
    return yushang_result


def _yushang_sources_reply(yushang_config: dict, yushang_health: dict) -> list[dict]:
    return [{**{yushang_key: yushang_value for yushang_key, yushang_value in yushang_entry.items()
                if yushang_key != "pack_id"},
             **yushang_health.get(yushang_entry["name"], {"status": "pending"})}
            for yushang_entry in yushang_config["sources"]]


def _yushang_pack_input(yushang_request, yushang_action: str) -> tuple[dict, str, str | None]:
    yushang_expected = {"pack", "revision"} if yushang_action == "apply" else {"pack"}
    if not isinstance(yushang_request, dict) or set(yushang_request) != yushang_expected:
        raise YushangManagerError("expected pack and revision for apply, or only pack for preview")
    yushang_revision = yushang_request.get("revision")
    if yushang_action == "apply" and not yushang_pack_digest(yushang_revision):
        raise YushangManagerError("apply requires the revision returned by preview")
    yushang_pack, yushang_digest = yushang_read_pack(yushang_request["pack"], _yushang_url_identity)
    return yushang_pack, yushang_digest, yushang_revision


def _yushang_no_pending_worker(yushang_root: Path) -> bool:
    # Under worker.lock, an outstanding launch ticket could otherwise obtain the
    # lease right after apply. Require an explicit stop for an orphaned launch.
    yushang_ticket = _yushang_ticket(yushang_root)
    if not yushang_ticket or _yushang_stop_requested(yushang_root, yushang_ticket["generation"]):
        return True
    return _yushang_read(yushang_root / "phase.json", {}) == {
        "generation": yushang_ticket["generation"], "phase": "stopped"}


def _yushang_pack_command(yushang_root: Path, yushang_port: int, yushang_action: str, yushang_entry) -> dict:
    yushang_config, yushang_config_digest = _yushang_settings(yushang_root, yushang_preview_defaults=True)
    yushang_health = _yushang_health(yushang_root, yushang_config)
    yushang_state, yushang_message = _yushang_snapshot(yushang_root, yushang_port)
    yushang_preview, yushang_applied = None, False
    try:
        if isinstance(yushang_entry, YushangManagerError):
            raise yushang_entry
        yushang_pack, yushang_digest, yushang_expected = _yushang_pack_input(yushang_entry, yushang_action)
        if yushang_pack['id'].startswith('official.'):
            raise YushangManagerError('reserved source pack ID prefix')
        with _yushang_lock(yushang_root / "worker.lock") as yushang_idle:
            yushang_stopped = (yushang_state == "stopped" and yushang_idle and
                               _yushang_no_pending_worker(yushang_root) and not _yushang_port_busy(yushang_port))
            if yushang_state == "stopped" and not yushang_stopped:
                yushang_message = "collector is not confirmed stopped; refresh its state and stop it first"
            if any(item['name'] in {v['name'] for v in YUSHANG_CHANNELS.values()} for item in yushang_pack['sources']):
                raise YushangManagerError('reserved domestic channel name')
            yushang_fingerprint = json.dumps(["antitone.sources/v1", str(yushang_root), yushang_port, yushang_config_digest,
                                              yushang_digest, yushang_stopped], ensure_ascii=True, separators=(",", ":")).encode()
            yushang_revision = hashlib.sha256(yushang_fingerprint).hexdigest()
            yushang_preview, yushang_next = yushang_pack_plan(yushang_config, yushang_pack, yushang_digest, yushang_revision,
                                                              yushang_stopped, _YUSHANG_MAX_SOURCES, _yushang_url_identity)
            if yushang_action == "apply":
                if not yushang_stopped:
                    raise YushangManagerError("collector must be stopped before applying a pack")
                if yushang_expected != yushang_revision:
                    raise YushangManagerError("preview revision is stale; preview the pack again")
                if yushang_preview["conflicts"]:
                    raise YushangManagerError("pack has conflicts; no source changes were saved")
                if not yushang_preview["unchanged"]:
                    _yushang_write(yushang_root / "feeds.json", yushang_next)
                    # Ignore old health for changed/retired pack subscriptions without a second write.
                    yushang_keys = {yushang_source["name"]: _yushang_health_key(yushang_config, yushang_source)
                                    for yushang_source in yushang_config["sources"]}
                    yushang_health = {yushang_source["name"]: yushang_health[yushang_source["name"]]
                                      for yushang_source in yushang_next["sources"]
                                      if yushang_source["name"] in yushang_health and
                                      yushang_keys[yushang_source["name"]] == _yushang_health_key(yushang_next, yushang_source)}
                    yushang_config = yushang_next
                yushang_applied = True
    except (YushangManagerError, YushangPackError) as yushang_exc:
        yushang_state, yushang_message = "error", str(yushang_exc)
    except OSError:
        yushang_state, yushang_message = "error", "managed pack could not be saved"
    yushang_result = _yushang_result(yushang_port, yushang_state, _yushang_sources_reply(yushang_config, yushang_health),
                                     yushang_message)
    if yushang_preview is not None:
        yushang_result["preview"] = yushang_preview
    if yushang_applied:
        yushang_result["applied"] = True
    return yushang_result


def _yushang_command(yushang_args, yushang_entry) -> dict:
    yushang_root = _yushang_storage(yushang_args.data_dir)
    yushang_port = yushang_args.port
    with _yushang_lock(yushang_root / "cli.lock", _YUSHANG_LOCK_TIMEOUT) as yushang_locked:
        if not yushang_locked:
            raise YushangManagerError("another manager command is busy")
        if yushang_args.command in {"preview", "apply"}:
            return _with_channels(yushang_root, _yushang_pack_command(yushang_root, yushang_port, yushang_args.command, yushang_entry))
        yushang_config, _ = _yushang_settings(yushang_root, yushang_initialize=True)
        yushang_sources = yushang_config["sources"]
        yushang_health = _yushang_health(yushang_root, yushang_config)
        yushang_state, yushang_message = _yushang_snapshot(yushang_root, yushang_port)
        if yushang_args.command == 'channels':
            if yushang_state != 'stopped':
                raise YushangManagerError('stop collector before changing channels')
            _set_channels(yushang_root, yushang_port, yushang_entry)
        elif yushang_args.command == "start" and yushang_state not in {"running", "external"}:
            with _yushang_lock(yushang_root / "worker.lock") as yushang_idle:
                if yushang_idle:
                    # Invalidate any orphaned launch before releasing the lease to the new child.
                    yushang_generation = secrets.token_hex(16)
                    _yushang_write(yushang_root / "ticket.json", {"generation": yushang_generation, "port": yushang_port})
            if yushang_idle:
                yushang_state, yushang_message = _yushang_launch(yushang_args.data_dir, yushang_root, yushang_port,
                                                                yushang_generation)
        elif yushang_args.command == "stop":
            yushang_state, yushang_message = _yushang_stop(yushang_root, yushang_port)
        elif yushang_args.command == "add":
            try:
                if isinstance(yushang_entry, YushangManagerError):
                    raise yushang_entry
                if yushang_state not in {"running", "stopped"}:
                    raise YushangManagerError(yushang_message or "collector is not managed here")
                yushang_identity = _yushang_url_identity(yushang_entry["url"])
                for yushang_existing in yushang_sources:
                    yushang_same_url = _yushang_url_identity(yushang_existing["url"]) == yushang_identity
                    yushang_same_name = yushang_existing["name"] == yushang_entry["name"]
                    if yushang_same_url and yushang_same_name:
                        break  # Idempotent: do not change ownership of an existing source.
                    if yushang_same_url or yushang_same_name:
                        raise YushangManagerError("a source with this name or URL already exists")
                else:
                    if len(yushang_sources) >= _YUSHANG_MAX_SOURCES:
                        raise YushangManagerError(f"at most {_YUSHANG_MAX_SOURCES} sources are allowed")
                    yushang_next = {"sources": [*yushang_sources, yushang_entry]}
                    if yushang_config["packs"]:
                        yushang_next["packs"] = yushang_config["packs"]
                    _yushang_write(yushang_root / "feeds.json", yushang_next)
                    yushang_config = {**yushang_config, **yushang_next}
            except YushangManagerError as yushang_exc:
                yushang_state, yushang_message = "error", str(yushang_exc)
            except OSError:
                yushang_state, yushang_message = "error", "managed sources could not be saved"
        if yushang_args.command in {"start", "stop"}:
            yushang_health = _yushang_health(yushang_root, yushang_config)
        return _with_channels(yushang_root, _yushang_result(yushang_port, yushang_state,
                               _yushang_sources_reply(yushang_config, yushang_health), yushang_message))


class _YushangCLI(argparse.ArgumentParser):
    def error(self, message):
        raise YushangManagerError("usage: yushang_manager.py --data-dir DIR --port PORT <status|start|stop|add|preview|apply|channels>")


def yushang_main() -> int:
    yushang_port = None
    try:
        yushang_cli = _YushangCLI(add_help=False, allow_abbrev=False)
        yushang_cli.add_argument("--data-dir", required=True, type=Path)
        yushang_cli.add_argument("--port", type=int, default=8101)
        yushang_cli.add_argument("--worker-generation")
        yushang_cli.add_argument("command", nargs="?", choices=("status", "start", "stop", "add", "preview", "apply", "channels"))
        yushang_args = yushang_cli.parse_args()
        if not 1 <= yushang_args.port <= 65535:
            raise YushangManagerError("port must be within 1..65535")
        yushang_port = yushang_args.port
        if yushang_args.worker_generation and yushang_args.command is None and _YUSHANG_GENERATION.fullmatch(yushang_args.worker_generation):
            return _yushang_worker(yushang_args.data_dir, yushang_port, yushang_args.worker_generation)
        if not yushang_args.command or yushang_args.worker_generation is not None:
            yushang_cli.error("")
        yushang_entry = None
        if yushang_args.command in {"add", "preview", "apply", "channels"}:
            try:
                yushang_limit = _YUSHANG_MAX_INPUT if yushang_args.command == "add" else YUSHANG_PACK_INPUT_LIMIT
                yushang_entry = _yushang_decode(sys.stdin.buffer.read(yushang_limit + 1), yushang_limit)
                if yushang_args.command == "add":
                    yushang_entry = _yushang_source(yushang_entry)
            except YushangManagerError as yushang_exc:
                yushang_entry = yushang_exc
        yushang_output = _yushang_command(yushang_args, yushang_entry)
    except YushangManagerError as yushang_exc:
        yushang_output = _yushang_result(yushang_port, "error", [], str(yushang_exc))
    except (OSError, ValueError, RecursionError) as yushang_exc:
        yushang_output = _yushang_result(yushang_port, "error", [], f"collector manager failed ({type(yushang_exc).__name__})")
    print(json.dumps(yushang_output, ensure_ascii=True, separators=(",", ":")), flush=True)
    return int(yushang_output["state"] == "error")


if __name__ == "__main__":
    raise SystemExit(yushang_main())

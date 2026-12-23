"""Independent Antitone collector launcher; keep this launcher and its trust root installed.

The collector calls barrier after SQLite initialization and ready after its inert
Admin setup, before traffic, workers or system credentials. A trial never leaves
ready. Only the live launch can be released, after the pointer is durable.
"""
from __future__ import annotations

import argparse
from contextlib import closing, contextmanager, ExitStack
import hashlib
import hmac
from http import client, server
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import zipfile
import zlib

_YUSHANG_ENV = 'ANTITONE_YUSHANG_SUPERVISOR_SESSION'
_YUSHANG_ARCHIVE_MAX = 32 * 1024**2
_YUSHANG_UNPACKED_MAX = 48 * 1024**2
_YUSHANG_MEMBER_MAX = 8 * 1024**2
_YUSHANG_JSON_MAX = 256 * 1024
_YUSHANG_TIMEOUT = 45.0
_YUSHANG_NAME = re.compile(r'yushang_[a-z0-9_]+\.(?:py|html|js|css|json|txt)|default-feeds\.json', re.ASCII)
YUSHANG_DEFAULT_PORT = 8101
_YUSHANG_VERSION = re.compile(r'(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}', re.ASCII)
_YUSHANG_ID = re.compile(r'[0-9a-f]{32}', re.ASCII)
_YUSHANG_REQUIRED = {'yushang_collector.py', 'yushang_supervisor.py', 'yushang_updates.py',
                     'yushang_release_key.txt', 'default-feeds.json'}
_YUSHANG_ADMIN_FILES = ('instance.json', 'schedule.json', 'feeds.json', 'channels.json', 'release-state.json')
_YUSHANG_ENTRY = '''import runpy, sys
from pathlib import Path
yushang_code, yushang_trial = sys.argv[1:3]
if yushang_trial == 'trial':
    def yushang_trial_audit(yushang_event, yushang_args):
        if yushang_event in ('socket.connect', 'socket.sendto', 'socket.sendmsg', 'socket.getaddrinfo', 'socket.gethostbyname',
                'socket.gethostbyaddr', 'socket.getnameinfo', 'subprocess.Popen', 'os.system',
                'os.exec', 'os.posix_spawn', 'os.fork', 'os.forkpty'):
            raise PermissionError('outbound activity disabled in update trial')
        if yushang_event == 'socket.bind' and yushang_args[1][0] != '127.0.0.1':
            raise PermissionError('update trial is IPv4 loopback only')
    sys.addaudithook(yushang_trial_audit)
sys.path.append(yushang_code)
if sys.argv[3] == '--managed-child':
    from yushang_manager import _yushang_worker
    raise SystemExit(_yushang_worker(Path(sys.argv[4]), int(sys.argv[5]), sys.argv[6], supervised=True))
sys.argv = [str(Path(yushang_code) / 'yushang_collector.py'), *sys.argv[3:]]
runpy.run_path(sys.argv[0], run_name='__main__')
'''


def _yushang_require(yushang_condition, yushang_message='无效的采集端更新状态'):
    if not yushang_condition:
        raise ValueError(yushang_message)


def yushang_data_home() -> Path:
    """Per-user data, independent of the unpacked code and working directory."""
    if os.name == 'nt':
        yushang_local = os.environ.get('LOCALAPPDATA')
        yushang_parent = Path(yushang_local) if yushang_local else Path.home() / 'AppData' / 'Local'
        _yushang_require(yushang_parent.is_absolute(), 'LOCALAPPDATA 必须是绝对路径')
        return yushang_parent / 'Antitone Collector'
    if sys.platform == 'darwin':
        return Path.home() / 'Library' / 'Application Support' / 'Antitone Collector'
    yushang_xdg = Path(os.environ.get('XDG_DATA_HOME', ''))
    return (yushang_xdg if yushang_xdg.is_absolute() else Path.home() / '.local' / 'share') / 'antitone-collector'


def yushang_standalone_paths(yushang_db, yushang_base):
    yushang_default = yushang_data_home() / 'news.sqlite3'
    yushang_legacy = yushang_base / '.yushang-data' / 'news.sqlite3'
    if yushang_db is None and os.path.lexists(yushang_legacy):
        raise ValueError('启动目录发现旧版默认数据库。未切换或迁移；请用 --db 明确选择旧库或新的独立路径。')
    yushang_path = (yushang_db or yushang_default).expanduser().absolute()
    try:
        _yushang_kind(yushang_path.lstat())
    except FileNotFoundError:
        pass
    yushang_path = yushang_path.resolve()
    yushang_is_default = yushang_path == yushang_default.resolve()
    return yushang_path, yushang_is_default, yushang_legacy


def yushang_standalone_config(yushang_db, yushang_is_default):
    return yushang_db.parent / ('feeds.json' if yushang_is_default else '.' + yushang_db.name + '-feeds.json')


def yushang_bootstrap_feeds(yushang_path, yushang_db, yushang_base, *, yushang_seed, yushang_reuse=False, yushang_presets=True):
    """Persist the initial input once under the database's supervisor lock."""
    from yushang_collector import _yushang_check_db_owner, yushang_db as yushang_open_db, yushang_load_config
    if not os.path.lexists(yushang_path):
        _yushang_require(not yushang_reuse, '实例的固定启动配置文件缺失，请从备份恢复后重试')
        yushang_config = {'sources': []}
        yushang_fresh = False
        if os.path.lexists(yushang_db):
            with closing(yushang_open_db(yushang_db, yushang_read_only=True)) as yushang_existing:
                _yushang_check_db_owner(yushang_existing)
        elif yushang_seed:
            yushang_edited = yushang_db.parent / ('.' + yushang_db.name + '-admin') / '.yushang-manager' / 'instance.json'
            _yushang_require(not os.path.lexists(yushang_edited), '发现已有后台来源，请从备份恢复原数据库和配置，或选择新的 --db')
            yushang_bundled = yushang_base / 'default-feeds.json'
            yushang_initial = yushang_load_config(yushang_bundled)
            yushang_config = json.loads(yushang_bundled.read_text(encoding='utf-8'))
            yushang_fresh = yushang_presets and yushang_path == yushang_db.parent/'feeds.json' and yushang_db.name == 'news.sqlite3'
        _yushang_atomic(yushang_path, yushang_config)
        if yushang_fresh:
            from yushang_admin import yushang_seed_presets
            from yushang_manager import _yushang_storage
            yushang_seed_presets(_yushang_storage(yushang_db.parent/'.news.sqlite3-admin'), yushang_config, yushang_initial)
    _yushang_kind(yushang_path.lstat())


def _yushang_version(yushang_value):
    _yushang_require(isinstance(yushang_value, str) and _YUSHANG_VERSION.fullmatch(yushang_value), '无效的采集端版本号')
    return tuple(map(int, yushang_value.split('.')))


def _yushang_id(yushang_value):
    _yushang_require(isinstance(yushang_value, str) and _YUSHANG_ID.fullmatch(yushang_value))
    return yushang_value


def _yushang_kind(yushang_stat, *, yushang_dir=False, yushang_private=False):
    _yushang_require((stat.S_ISDIR(yushang_stat.st_mode) if yushang_dir else stat.S_ISREG(yushang_stat.st_mode))
                     and not (getattr(yushang_stat, 'st_file_attributes', 0) & 0x400)
                     and (yushang_dir or yushang_stat.st_nlink == 1), '预期普通目录或文件，不接受链接')
    if yushang_private and os.name != 'nt':
        _yushang_require(yushang_stat.st_uid == os.geteuid() and not yushang_stat.st_mode & 0o077,
                         '版本目录和控制文件仅允许当前用户访问（0700/0600）')


def _yushang_private_dir(yushang_path, *, yushang_root=False):
    if yushang_root and os.name != 'nt':
        for yushang_parent in (yushang_path.parent.resolve(), *yushang_path.parent.resolve().parents):
            yushang_stat = yushang_parent.stat()
            _yushang_require(yushang_stat.st_uid in (0, os.geteuid()) and
                             (not yushang_stat.st_mode & 0o022 or yushang_stat.st_mode & stat.S_ISVTX),
                             '版本目录上级须为可信目录；共享可写目录须设置 sticky bit')
    if os.name == 'nt' and yushang_root:
        from yushang_manager import _yushang_windows_private_root
        _yushang_windows_private_root(yushang_path)
    else:
        yushang_path.mkdir(mode=0o700, exist_ok=True)
    _yushang_kind(yushang_path.lstat(), yushang_dir=True, yushang_private=True)
    return yushang_path


def _yushang_fsync_dir(yushang_directory):
    # Windows does not expose POSIX directory fsync via os.open.
    if os.name != 'nt':
        yushang_fd = os.open(yushang_directory, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(yushang_fd)
        finally:
            os.close(yushang_fd)


@contextmanager
def _yushang_read_file(yushang_path, *, yushang_private=False):
    yushang_before = yushang_path.lstat()
    _yushang_kind(yushang_before, yushang_private=yushang_private)
    yushang_fd = os.open(yushang_path, os.O_RDONLY | getattr(os, 'O_NONBLOCK', 0) |
                         getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_BINARY', 0))
    with os.fdopen(yushang_fd, 'rb') as yushang_stream:
        yushang_after = os.fstat(yushang_stream.fileno())
        _yushang_kind(yushang_after, yushang_private=yushang_private)
        _yushang_require(os.path.samestat(yushang_before, yushang_after), '源文件在检查期间已变化')
        yield yushang_stream


def _yushang_json(yushang_path):
    with _yushang_read_file(yushang_path, yushang_private=True) as yushang_stream:
        yushang_raw = yushang_stream.read(_YUSHANG_JSON_MAX + 1)
    _yushang_require(len(yushang_raw) <= _YUSHANG_JSON_MAX)
    yushang_value = json.loads(yushang_raw)
    _yushang_require(isinstance(yushang_value, dict))
    return yushang_value


def _yushang_atomic(yushang_path, yushang_value):
    yushang_raw = json.dumps(yushang_value, ensure_ascii=True, allow_nan=False, separators=(',', ':')).encode('ascii')
    _yushang_require(len(yushang_raw) <= _YUSHANG_JSON_MAX)
    yushang_fd, yushang_tmp = tempfile.mkstemp(dir=yushang_path.parent)
    try:
        with os.fdopen(yushang_fd, 'wb') as yushang_stream:
            yushang_stream.write(yushang_raw)
            yushang_stream.flush()
            os.fsync(yushang_stream.fileno())
        os.replace(yushang_tmp, yushang_path)
        _yushang_fsync_dir(yushang_path.parent)
    finally:
        Path(yushang_tmp).unlink(missing_ok=True)


def _yushang_transfer(yushang_in, yushang_out, yushang_limit):
    yushang_hash = hashlib.sha256()
    yushang_size = 0
    while yushang_chunk := yushang_in.read(min(65536, yushang_limit - yushang_size + 1)):
        yushang_size += len(yushang_chunk)
        _yushang_require(yushang_size <= yushang_limit, '文件超过更新体积上限')
        yushang_hash.update(yushang_chunk)
        if yushang_out is not None:
            yushang_out.write(yushang_chunk)
    if yushang_out is not None:
        yushang_out.flush()
        os.fsync(yushang_out.fileno())
    return yushang_size, yushang_hash.hexdigest()


def _yushang_new_file(yushang_path):
    return os.fdopen(os.open(yushang_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL |
                             getattr(os, 'O_BINARY', 0), 0o600), 'wb')


def _yushang_copy(yushang_source, yushang_target, yushang_limit=_YUSHANG_MEMBER_MAX, *, yushang_private=False):
    with _yushang_read_file(yushang_source, yushang_private=yushang_private) as yushang_in, _yushang_new_file(yushang_target) as yushang_out:
        return _yushang_transfer(yushang_in, yushang_out, yushang_limit)


def _yushang_session(yushang_db):
    yushang_value = os.environ.get(_YUSHANG_ENV)
    if not yushang_value:
        return None
    yushang_path = Path(yushang_value)
    _yushang_require(yushang_path.is_absolute())
    _yushang_kind(yushang_path.lstat(), yushang_dir=True, yushang_private=True)
    yushang_meta = _yushang_json(yushang_path / 'launch.json')
    _yushang_require(yushang_meta['db'] == str(Path(yushang_db).resolve()) and yushang_meta['parent'] == os.getppid()
                     and yushang_meta['mode'] in ('trial', 'live') and yushang_meta['nonce'] == _yushang_id(yushang_path.name),
                     '采集端与 supervisor 启动会话不匹配')
    return yushang_path, yushang_meta


@contextmanager
def yushang_admission(yushang_db: Path):
    """CLI lifetime exclusion against backup/restore; acquire before service.lock."""
    if _yushang_session(yushang_db) is not None:
        yield
        return
    from yushang_manager import _yushang_lock, _yushang_storage
    yushang_path = Path(yushang_db).resolve()
    yushang_admin = _yushang_storage(yushang_path.parent / ('.' + yushang_path.name + '-admin'))
    with _yushang_lock(yushang_admin / 'supervisor.lock') as yushang_locked:
        _yushang_require(yushang_locked, '此数据库由独立 supervisor 管理；请勿同时启动另一份采集端')
        yield


def yushang_managed(yushang_db: Path) -> bool:
    """Only this independent launch, not source CLI or the desktop-managed server."""
    try:
        yushang_context = _yushang_session(yushang_db)
        return yushang_context is not None and yushang_context[1]['mode'] == 'live'
    except (OSError, ValueError, KeyError, TypeError):
        return False


def yushang_trial(yushang_db: Path) -> bool:
    """True during candidate validation against a shadow DB; do not touch credentials."""
    yushang_context = _yushang_session(yushang_db)
    return yushang_context is not None and yushang_context[1]['mode'] == 'trial'


def yushang_promoted(yushang_db: Path) -> dict | None:
    """Signed envelope only for this live launch, after readiness and durable promotion."""
    if not yushang_managed(yushang_db):
        return None
    try:
        yushang_path, yushang_meta = _yushang_session(yushang_db)
        yushang_go = _yushang_json(yushang_path / 'go.json')
        _yushang_require(yushang_go['nonce'] == yushang_meta['nonce'])
        yushang_result = yushang_go['envelope']
        return yushang_result if isinstance(yushang_result, dict) else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


def yushang_submit(yushang_db: Path, yushang_envelope: dict, yushang_archive: Path) -> None:
    """Atomically queue one request for this running child; its clean exit is the handoff."""
    from yushang_manager import _yushang_lock
    yushang_context = _yushang_session(yushang_db)
    _yushang_require(yushang_context is not None and yushang_context[1]['mode'] == 'live', '当前采集端未由独立 supervisor 启动')
    yushang_path, yushang_meta = yushang_context
    _yushang_require(_yushang_json(yushang_path / 'go.json')['nonce'] == yushang_meta['nonce'])
    _yushang_require(isinstance(yushang_envelope, dict))
    with _yushang_lock(yushang_path / 'submit.lock') as yushang_locked:
        _yushang_require(yushang_locked and not (yushang_path / 'request').exists(), '当前已提交采集端更新')
        yushang_stage = Path(tempfile.mkdtemp(dir=yushang_path))
        try:
            _yushang_copy(Path(yushang_archive), yushang_stage / 'archive.zip', _YUSHANG_ARCHIVE_MAX)
            _yushang_atomic(yushang_stage / 'envelope.json', yushang_envelope)
            yushang_stage.rename(yushang_path / 'request')
            _yushang_fsync_dir(yushang_path)
        finally:
            if yushang_stage.exists():
                shutil.rmtree(yushang_stage)


def _yushang_validate_launch(yushang_db, yushang_ver, yushang_port):
    yushang_context = _yushang_session(yushang_db)
    if yushang_context is not None:
        _, yushang_meta = yushang_context
        _yushang_require(yushang_meta['version'] == yushang_ver and yushang_meta['port'] in (0, yushang_port)
                         and type(yushang_port) is int and 1 <= yushang_port <= 65535,
                         '采集端版本或绑定端口与 supervisor 不匹配')
    return yushang_context


def yushang_barrier(yushang_db: Path, yushang_version: str, yushang_port: int) -> None:
    """Call after yushang_init_db and before constructing the inert Admin."""
    yushang_context = _yushang_validate_launch(yushang_db, yushang_version, yushang_port)
    if yushang_context:
        yushang_path, yushang_meta = yushang_context
        _yushang_atomic(yushang_path / 'barrier.json', dict(nonce=yushang_meta['nonce'], pid=os.getpid(), port=yushang_port))


class _YushangProbe(server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != '/' + self.server.yushang_nonce:
            self.send_error(404)
            return
        self.send_response(204)
        self.end_headers()

    def setup(self):
        self.request.settimeout(0.5)
        super().setup()

    def log_message(self, yushang_format, *yushang_args):
        pass


def yushang_ready(yushang_db: Path, yushang_version: str, yushang_port: int) -> None:
    """Private readiness probe, before enabling HTTP servicing or any business activity."""
    yushang_context = _yushang_validate_launch(yushang_db, yushang_version, yushang_port)
    if not yushang_context:
        return
    yushang_path, yushang_meta = yushang_context
    yushang_proof = dict(nonce=yushang_meta['nonce'], pid=os.getpid(), port=yushang_port)
    _yushang_require(_yushang_json(yushang_path / 'barrier.json') == yushang_proof, '启动未完成 SQLite 检查点')
    with server.HTTPServer(('127.0.0.1', 0), _YushangProbe) as yushang_listener:
        yushang_listener.yushang_nonce = secrets.token_hex(32)
        yushang_listener.timeout = 0.10
        _yushang_atomic(yushang_path / 'ready.json', dict(yushang_proof, probe=yushang_listener.server_port,
                                                       challenge=yushang_listener.yushang_nonce))
        yushang_end = time.monotonic() + _YUSHANG_TIMEOUT + 10
        while time.monotonic() < yushang_end and os.getppid() == yushang_meta['parent']:
            if (yushang_path / 'stop.json').exists():
                raise SystemExit(0)
            if yushang_meta['mode'] == 'live' and (yushang_path / 'go.json').exists():
                _yushang_require(_yushang_json(yushang_path / 'go.json')['nonce'] == yushang_meta['nonce'])
                return
            yushang_listener.handle_request()
    raise ValueError('supervisor 就绪握手超时')


def _yushang_archive(yushang_source, yushang_package, yushang_code, *, yushang_extract):
    """Read, hash and unpack the same open descriptor; compare bytes on subsequent starts."""
    with _yushang_read_file(yushang_source, yushang_private=True) as yushang_in:
        yushang_size, yushang_hash = _yushang_transfer(yushang_in, None, _YUSHANG_ARCHIVE_MAX)
        _yushang_require(type(yushang_package['bytes']) is int and yushang_size == yushang_package['bytes']
                         and hmac.compare_digest(yushang_hash, yushang_package['sha256']), '采集端升级包大小或 SHA-256 不匹配')
        yushang_in.seek(0)
        with zipfile.ZipFile(yushang_in) as yushang_zip:
            yushang_entries = yushang_zip.infolist()
            _yushang_require(0 < len(yushang_entries) <= 128, '升级包条目数超限')
            yushang_names = set()
            yushang_total = 0
            for yushang_entry in yushang_entries:
                yushang_name = yushang_entry.orig_filename
                yushang_type = stat.S_IFMT(yushang_entry.external_attr >> 16)
                _yushang_require(yushang_name == yushang_entry.filename and _YUSHANG_NAME.fullmatch(yushang_name)
                                 and len(yushang_name) <= 100 and yushang_name not in yushang_names
                                 and yushang_type in (0, stat.S_IFREG) and not yushang_entry.external_attr & 0x410
                                 and not yushang_entry.flag_bits & 1
                                 and yushang_entry.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED),
                                 '升级包含非法、重复或特殊文件')
                yushang_names.add(yushang_name)
                yushang_total += yushang_entry.file_size
                _yushang_require(yushang_entry.file_size <= min(_YUSHANG_MEMBER_MAX, 200 * max(1, yushang_entry.compress_size))
                                 and yushang_total <= _YUSHANG_UNPACKED_MAX, '升级包解压体积或压缩比超限')
            _yushang_require(_YUSHANG_REQUIRED <= yushang_names, '升级包缺少启动、更新或安全公钥文件')
            if not yushang_extract:
                _yushang_require({yushang_item.name for yushang_item in yushang_code.iterdir()} == yushang_names,
                                 '已安装版本目录与签名升级包不一致')
            for yushang_entry in yushang_entries:
                yushang_target = yushang_code / yushang_entry.filename
                with yushang_zip.open(yushang_entry) as yushang_member:
                    if yushang_extract:
                        with _yushang_new_file(yushang_target) as yushang_out:
                            yushang_actual, _ = _yushang_transfer(yushang_member, yushang_out, yushang_entry.file_size)
                    else:
                        yushang_actual, yushang_expected = _yushang_transfer(yushang_member, None, yushang_entry.file_size)
                        with _yushang_read_file(yushang_target, yushang_private=True) as yushang_installed:
                            _yushang_require(_yushang_transfer(yushang_installed, None, yushang_entry.file_size) ==
                                             (yushang_actual, yushang_expected), '已安装版本文件与签名升级包不一致')
                    _yushang_require(yushang_actual == yushang_entry.file_size, '升级包声明大小与实际内容不匹配')


@contextmanager
def _yushang_sqlite(yushang_path, yushang_mode):
    _yushang_kind(yushang_path.lstat())
    for yushang_suffix in ('-wal', '-shm', '-journal'):
        try:
            _yushang_kind(yushang_path.with_name(yushang_path.name + yushang_suffix).lstat())
        except FileNotFoundError:
            pass
    with closing(sqlite3.connect(yushang_path.as_uri() + '?mode=' + yushang_mode, uri=True, timeout=2)) as yushang_conn:
        yushang_conn.execute('PRAGMA trusted_schema=OFF')
        yield yushang_conn


def _yushang_integrity(yushang_conn):
    yushang_rows = yushang_conn.execute('PRAGMA integrity_check(1)').fetchall()
    _yushang_require(yushang_rows == [('ok',)], 'SQLite 完整性检查失败')


def _yushang_backup(yushang_source, yushang_target, *, yushang_restore=False):
    if not yushang_restore or not yushang_target.exists():
        _yushang_new_file(yushang_target).close()
    yushang_end = time.monotonic() + _YUSHANG_TIMEOUT

    def _yushang_progress(yushang_status, yushang_remaining, yushang_total):
        _yushang_require(time.monotonic() < yushang_end, 'SQLite 备份或回滚超时')

    with _yushang_sqlite(yushang_source, 'ro') as yushang_src, _yushang_sqlite(yushang_target, 'rw') as yushang_dst:
        if yushang_restore:
            _yushang_integrity(yushang_src)
        yushang_src.backup(yushang_dst, pages=256, progress=_yushang_progress, sleep=0.05)
        _yushang_integrity(yushang_dst)
    if os.name != 'nt':
        with _yushang_read_file(yushang_target) as yushang_file:
            os.fsync(yushang_file.fileno())
    _yushang_fsync_dir(yushang_target.parent)


class _YushangSupervisor:
    def __init__(self, yushang_args, yushang_base):
        from yushang_manager import _yushang_storage
        from yushang_updates import YUSHANG_API, YUSHANG_VERSION, yushang_verify
        self.yushang_args = yushang_args
        self.yushang_base, self.yushang_api = yushang_base, YUSHANG_API
        self.yushang_baseline, self.yushang_verify = YUSHANG_VERSION, yushang_verify
        _yushang_version(self.yushang_baseline)
        self.yushang_db = yushang_args.db.expanduser().absolute()
        self.yushang_config = yushang_args.config.expanduser().absolute()
        self.yushang_auto_config = getattr(yushang_args, 'yushang_auto_config', False)
        self.yushang_auto_versions = getattr(yushang_args, 'yushang_auto_versions', False)
        yushang_legacy_db = getattr(yushang_args, 'yushang_legacy_db', None)
        for yushang_path in (self.yushang_db, self.yushang_config):
            try:
                _yushang_kind(yushang_path.lstat())
            except FileNotFoundError:
                if yushang_path != self.yushang_db and not self.yushang_auto_config:
                    raise
        self.yushang_db, self.yushang_config = self.yushang_db.resolve(), self.yushang_config.resolve()
        _yushang_require(self.yushang_db != self.yushang_config and
                         (self.yushang_auto_versions or not self.yushang_config.is_relative_to(self.yushang_base)) and
                         (self.yushang_db == yushang_legacy_db or not self.yushang_db.is_relative_to(self.yushang_base)),
                         '数据库和配置须分开，数据库不能放在程序目录内（显式使用旧版数据库除外）')
        yushang_root = yushang_args.versions_dir.expanduser().absolute()
        _yushang_require(not yushang_root.resolve().is_relative_to(self.yushang_base) and
                         not self.yushang_base.is_relative_to(yushang_root.resolve()) and
                         not self.yushang_db.is_relative_to(yushang_root.resolve()) and
                         not self.yushang_config.is_relative_to(yushang_root.resolve()), '版本目录须与源码和外置数据分开')
        if self.yushang_auto_versions:
            yushang_root.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.yushang_root = _yushang_private_dir(yushang_root, yushang_root=True).resolve()
        self.yushang_generation = getattr(yushang_args,'generation',None)
        self.yushang_control = _yushang_storage(self.yushang_db.parent / ('.' + self.yushang_db.name + '-admin'))
        self.yushang_admin = self.yushang_db.parent if self.yushang_generation else self.yushang_control
        self.yushang_versions = _yushang_private_dir(self.yushang_root / 'versions')
        self.yushang_runs = _yushang_private_dir(self.yushang_root / 'runs')
        self.yushang_backups = _yushang_private_dir(self.yushang_root / 'backups')
        self.yushang_active = self.yushang_root / 'active.json'
        self.yushang_pending = self.yushang_root / 'pending.json'
        self.yushang_process = None
        self.yushang_stopping = False

    @contextmanager
    def _yushang_service(self):
        from yushang_manager import _yushang_lock
        with _yushang_lock(self.yushang_control / 'service.lock', yushang_timeout=2) as yushang_locked:
            _yushang_require(yushang_locked, '同一数据库仍有采集进程；未修改库，请停止后重试')
            yield

    def _yushang_document(self, yushang_envelope):
        yushang_doc = self.yushang_verify(yushang_envelope)
        _yushang_require(yushang_doc.get('schema') == 'antitone.release/v1' and
                         yushang_doc['collector']['api'] == self.yushang_api and
                         'package' in yushang_doc['collector'], '当前 supervisor 不支持此更新 API 或缺少升级包')
        return yushang_doc

    def _yushang_install(self, yushang_envelope=None, yushang_archive=None, yushang_doc=None):
        yushang_ident = secrets.token_hex(16)
        yushang_install = _yushang_private_dir(self.yushang_versions / yushang_ident)
        try:
            yushang_code = _yushang_private_dir(yushang_install / 'code')
            if yushang_doc is None:
                yushang_names = {yushang_path.name for yushang_path in self.yushang_base.iterdir()
                                 if _YUSHANG_NAME.fullmatch(yushang_path.name)}
                _yushang_require(_YUSHANG_REQUIRED <= yushang_names, '初始安装缺少更新模块或公钥文本文件')
                for yushang_name in sorted(yushang_names):
                    _yushang_copy(self.yushang_base / yushang_name, yushang_code / yushang_name)
                yushang_version = self.yushang_baseline
            else:
                yushang_package = yushang_doc['collector']['package']
                yushang_copy = yushang_install / 'archive.zip'
                _yushang_copy(yushang_archive, yushang_copy, _YUSHANG_ARCHIVE_MAX, yushang_private=True)
                _yushang_archive(yushang_copy, yushang_package, yushang_code, yushang_extract=True)
                with _yushang_read_file(self.yushang_base / 'yushang_release_key.txt') as yushang_root_key, \
                        _yushang_read_file(yushang_code / 'yushang_release_key.txt', yushang_private=True) as yushang_key:
                    _yushang_require(yushang_root_key.read(4097).strip() == yushang_key.read(4097).strip(),
                                     '升级包内发布公钥与安装信任根不同')
                yushang_version = yushang_doc['collector']['version']
            _yushang_fsync_dir(yushang_code)
            _yushang_fsync_dir(yushang_install)
            _yushang_fsync_dir(self.yushang_versions)
            return dict(id=yushang_ident, version=yushang_version, envelope=yushang_envelope)
        except BaseException:
            shutil.rmtree(yushang_install)
            raise

    def _yushang_code(self, yushang_pointer):
        yushang_install = self.yushang_versions / _yushang_id(yushang_pointer['id'])
        yushang_code = yushang_install / 'code'
        for yushang_path in (yushang_install, yushang_code):
            _yushang_kind(yushang_path.lstat(), yushang_dir=True, yushang_private=True)
        _yushang_version(yushang_pointer['version'])
        if yushang_pointer['envelope'] is not None:
            yushang_doc = self._yushang_document(yushang_pointer['envelope'])
            _yushang_require(yushang_doc['collector']['version'] == yushang_pointer['version'])
            _yushang_archive(yushang_install / 'archive.zip', yushang_doc['collector']['package'], yushang_code, yushang_extract=False)
        else:
            for yushang_name in _YUSHANG_REQUIRED:
                _yushang_kind((yushang_code / yushang_name).lstat(), yushang_private=True)
        return yushang_code

    def _yushang_launch(self, yushang_pointer, yushang_db, yushang_config, *, yushang_trial, yushang_work):
        _yushang_require(not self.yushang_stopping, 'supervisor 正在停止')
        yushang_code = self._yushang_code(yushang_pointer)
        yushang_nonce = secrets.token_hex(16)
        yushang_run = _yushang_private_dir(self.yushang_runs / yushang_nonce)
        yushang_mode = 'trial' if yushang_trial else 'live'
        yushang_port = 0 if yushang_trial else self.yushang_args.port
        _yushang_atomic(yushang_run / 'launch.json', dict(nonce=yushang_nonce, parent=os.getpid(),
                        db=str(yushang_db), mode=yushang_mode, version=yushang_pointer['version'], port=yushang_port))
        if yushang_trial:
            # Do not lend the trial service secrets, the real home, or the real temporary directory.
            yushang_env = {yushang_key: os.environ[yushang_key] for yushang_key in ('SystemRoot', 'WINDIR', 'LANG', 'LC_ALL')
                           if yushang_key in os.environ}
            for yushang_key in ('HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP', 'XDG_CONFIG_HOME',
                                'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR'):
                yushang_env[yushang_key] = str(yushang_work)
        else:
            yushang_env = os.environ.copy()
        yushang_env[_YUSHANG_ENV] = str(yushang_run)
        yushang_cmd = [sys.executable, '-I', '-B', '-S', '-c', _YUSHANG_ENTRY, str(yushang_code), yushang_mode,
                       '--db', str(yushang_db), '--config', str(yushang_config), '--port', str(yushang_port)]
        if yushang_trial or self.yushang_args.local_only or getattr(self.yushang_args, 'merchant_mode', False):
            yushang_cmd += ['--local-only']
        if not yushang_trial and getattr(self.yushang_args, 'merchant_mode', False):
            yushang_cmd += ['--merchant-mode', '--merchant-port', str(self.yushang_args.merchant_port)]
        if yushang_trial or self.yushang_args.start_paused:
            yushang_cmd += ['--start-paused']
        for yushang_channel in self.yushang_args.channel:
            yushang_cmd += ['--channel', yushang_channel]
        if self.yushang_generation:
            yushang_cmd = yushang_cmd[:8] + ['--managed-child', str(yushang_db.parent.parent),str(yushang_port),self.yushang_generation]
        self.yushang_process = subprocess.Popen(yushang_cmd, env=yushang_env, cwd=yushang_work,
                                                start_new_session=os.name != 'nt')
        try:
            self._yushang_probe(yushang_run, yushang_port, yushang_db)
        except BaseException:
            self._yushang_stop(yushang_run)
            raise
        return yushang_run

    def _yushang_probe(self, yushang_run, yushang_port, yushang_db):
        yushang_end = time.monotonic() + _YUSHANG_TIMEOUT
        while time.monotonic() < yushang_end and not self.yushang_stopping:
            _yushang_require(self.yushang_process.poll() is None, '候选采集进程在就绪前退出')
            try:
                yushang_ready = _yushang_json(yushang_run / 'ready.json')
                break
            except FileNotFoundError:
                time.sleep(0.04)
        else:
            raise ValueError('候选采集进程未完成就绪握手')
        _yushang_require(yushang_ready['pid'] == self.yushang_process.pid and yushang_ready['nonce'] == yushang_run.name
                         and (not yushang_port or yushang_port == yushang_ready['port']) and
                         type(yushang_ready['probe']) is int and 1 <= yushang_ready['probe'] <= 65535 and
                         isinstance(yushang_ready['challenge'], str) and re.fullmatch('[a-f0-9]{64}', yushang_ready['challenge']))
        with closing(client.HTTPConnection('127.0.0.1', yushang_ready['probe'], timeout=2)) as yushang_http:
            yushang_http.request('GET', '/' + yushang_ready['challenge'])
            with yushang_http.getresponse() as yushang_reply:
                _yushang_require(yushang_reply.status == 204, '候选采集进程未响应本机健康探测')
        with _yushang_sqlite(yushang_db, 'ro') as yushang_conn:
            _yushang_integrity(yushang_conn)
        _yushang_require(self.yushang_process.poll() is None and not self.yushang_stopping, '候选进程停止，未放行')

    def _yushang_stop(self, yushang_run=None):
        yushang_proc = self.yushang_process
        if yushang_proc is None or yushang_proc.poll() is not None:
            return
        if yushang_run is not None:
            try:
                _yushang_atomic(yushang_run / 'stop.json', {})
                yushang_proc.wait(timeout=2)
                return
            except (OSError, subprocess.TimeoutExpired):
                pass
        try:
            yushang_proc.terminate()
            yushang_proc.wait(timeout=5)
        except ProcessLookupError:
            yushang_proc.wait()
        except subprocess.TimeoutExpired:
            yushang_proc.kill()
            yushang_proc.wait()

    def _yushang_release(self, yushang_run, yushang_pointer):
        _yushang_require(not self.yushang_stopping and self.yushang_process.poll() is None, '候选进程停止，未放行')
        _yushang_atomic(yushang_run / 'go.json', dict(nonce=yushang_run.name, envelope=yushang_pointer['envelope']))

    def _yushang_recover(self, yushang_current):
        try:
            yushang_pending = _yushang_json(self.yushang_pending)
        except FileNotFoundError:
            return yushang_current
        yushang_old = yushang_pending['old']
        yushang_switched = yushang_pending['next'] == yushang_current['id']
        _yushang_require(yushang_switched or yushang_old == yushang_current, '回滚日志与当前版本不一致')
        yushang_opened = False
        if yushang_switched and yushang_pending['live'] is not None:
            yushang_live = self.yushang_runs / _yushang_id(yushang_pending['live'])
            _yushang_kind(yushang_live.lstat(), yushang_dir=True, yushang_private=True)
            try:
                yushang_go = _yushang_json(yushang_live / 'go.json')
                _yushang_require(yushang_go == dict(nonce=yushang_live.name, envelope=yushang_current['envelope']))
                yushang_opened = True
            except FileNotFoundError:
                pass
        if not yushang_opened:
            yushang_backup = self.yushang_backups / _yushang_id(yushang_pending['backup'])
            _yushang_kind(yushang_backup.lstat(), yushang_dir=True, yushang_private=True)
            _yushang_kind((yushang_backup / 'backup.sqlite3').lstat(), yushang_private=True)
            with self._yushang_service():
                _yushang_backup(yushang_backup / 'backup.sqlite3', self.yushang_db, yushang_restore=True)
            if yushang_switched:
                _yushang_atomic(self.yushang_active, yushang_old)
                yushang_current = yushang_old
        self.yushang_pending.unlink()
        _yushang_fsync_dir(self.yushang_root)
        return yushang_current

    def _yushang_update(self, yushang_run, yushang_current):
        from yushang_manager import _yushang_storage
        yushang_request = yushang_run / 'request'
        _yushang_kind(yushang_request.lstat(), yushang_dir=True, yushang_private=True)
        yushang_envelope = _yushang_json(yushang_request / 'envelope.json')
        yushang_doc = self._yushang_document(yushang_envelope)
        _yushang_require(_yushang_version(yushang_doc['collector']['version']) > _yushang_version(yushang_current['version']) and
                         (yushang_current['envelope'] is None or _yushang_version(yushang_doc['release']) >
                          _yushang_version(self._yushang_document(yushang_current['envelope'])['release'])),
                         '采集端和发布版本均须严格递增')
        yushang_next = self._yushang_install(yushang_envelope, yushang_request / 'archive.zip', yushang_doc)
        with self._yushang_service():
            yushang_backup = _yushang_private_dir(self.yushang_backups / yushang_next['id'])
            _yushang_backup(self.yushang_db, yushang_backup / 'backup.sqlite3')
            _yushang_copy(self.yushang_config, yushang_backup / 'config.json')
            for yushang_name in _YUSHANG_ADMIN_FILES:
                try:
                    _yushang_copy(self.yushang_admin / yushang_name, yushang_backup / yushang_name, yushang_private=True)
                except FileNotFoundError:
                    pass
            _yushang_fsync_dir(yushang_backup)
            _yushang_fsync_dir(self.yushang_backups)
            with tempfile.TemporaryDirectory(dir=self.yushang_root) as yushang_tmp:
                yushang_trial = Path(yushang_tmp)
                yushang_trial_base = _yushang_storage(yushang_trial) if self.yushang_generation else yushang_trial
                yushang_trial_db, yushang_trial_cfg = yushang_trial_base / self.yushang_db.name, yushang_trial / 'input.json'
                if yushang_trial_db == yushang_trial_cfg:
                    yushang_trial_cfg = yushang_trial / 'other-input.json'
                _yushang_backup(yushang_backup / 'backup.sqlite3', yushang_trial_db)
                _yushang_copy(yushang_backup / 'config.json', yushang_trial_cfg, yushang_private=True)
                yushang_admin_copy = yushang_trial_base if self.yushang_generation else _yushang_storage(yushang_trial / ('.' + yushang_trial_db.name + '-admin'))
                for yushang_name in _YUSHANG_ADMIN_FILES:
                    try:
                        _yushang_copy(yushang_backup / yushang_name, yushang_admin_copy / yushang_name, yushang_private=True)
                    except FileNotFoundError:
                        pass
                yushang_trial_run = self._yushang_launch(yushang_next, yushang_trial_db, yushang_trial_cfg,
                                                       yushang_trial=True, yushang_work=yushang_trial)
                self._yushang_stop(yushang_trial_run)
                _yushang_require(self.yushang_process.returncode == 0, '候选试启动未正常结束')
            yushang_journal = dict(old=yushang_current, next=yushang_next['id'], backup=yushang_backup.name, live=None)
            _yushang_atomic(self.yushang_pending, yushang_journal)
        # The collector now takes its normal service.lock on the fixed DB. No
        # business threads begin until its private readiness gate is released.
        yushang_live = self._yushang_launch(yushang_next, self.yushang_db, self.yushang_config,
                                           yushang_trial=False, yushang_work=self.yushang_root)
        try:
            with _yushang_read_file(self.yushang_config) as yushang_local, \
                    _yushang_read_file(yushang_backup / 'config.json', yushang_private=True) as yushang_saved:
                _yushang_require(_yushang_transfer(yushang_local, None, _YUSHANG_MEMBER_MAX) ==
                                 _yushang_transfer(yushang_saved, None, _YUSHANG_MEMBER_MAX), '试启动期间外置配置变化，取消升级')
            _yushang_atomic(self.yushang_pending, dict(yushang_journal, live=yushang_live.name))
            _yushang_atomic(self.yushang_active, yushang_next)
            self._yushang_release(yushang_live, yushang_next)
        except (OSError, ValueError):
            self._yushang_stop(yushang_live)
            raise
        self._yushang_recover(yushang_next)
        return yushang_live, yushang_next

    def _yushang_signal(self, yushang_signal, yushang_frame):
        self.yushang_stopping = True

    def _yushang_wait(self):
        while not self.yushang_stopping:
            try:
                return self.yushang_process.wait(timeout=0.20)
            except subprocess.TimeoutExpired:
                pass
        return 0

    def yushang_run(self):
        from yushang_manager import _yushang_lock, _yushang_port_busy
        yushang_signals = {yushang_sig: signal.signal(yushang_sig, self._yushang_signal) for yushang_sig in (signal.SIGINT, signal.SIGTERM)}
        try:
            with _yushang_lock(self.yushang_root / 'supervisor.lock') as yushang_root_lock, \
                    _yushang_lock(self.yushang_control / 'supervisor.lock') as yushang_db_lock, ExitStack() as yushang_cleanup:
                _yushang_require(yushang_root_lock and yushang_db_lock, '已存在此版本目录或数据库的 supervisor')
                yushang_cleanup.callback(self._yushang_stop)
                yushang_binding = self.yushang_root / 'installation.json'
                yushang_installation = dict(db=str(self.yushang_db), config=str(self.yushang_config), port=self.yushang_args.port,
                                            local_only=self.yushang_args.local_only, channels=self.yushang_args.channel)
                if self.yushang_args.port and not self.yushang_generation:
                    _yushang_require(not _yushang_port_busy(self.yushang_args.port),
                                     f'采集端端口 {self.yushang_args.port} 已被占用，请停止占用进程或使用 --port 指定其他端口')
                yushang_bound = os.path.lexists(yushang_binding)
                if yushang_bound:
                    yushang_saved = _yushang_json(yushang_binding)
                    if self.yushang_auto_versions:
                        # Port and listener scope are runtime options for the user-facing launcher.
                        yushang_saved.update(port=self.yushang_args.port, local_only=self.yushang_args.local_only)
                    _yushang_require(yushang_saved == yushang_installation,
                                     '请沿用版本目录绑定的数据库、配置与来源参数；更换需单独指定 --versions-dir')
                if self.yushang_auto_config:
                    yushang_bootstrap_feeds(self.yushang_config, self.yushang_db, self.yushang_base,
                                           yushang_seed=self.yushang_args.yushang_seed, yushang_reuse=yushang_bound,
                                           yushang_presets=not self.yushang_args.channel and not self.yushang_generation)
                if not yushang_bound:
                    if hasattr(self.yushang_args, 'yushang_seed') and not self.yushang_generation:
                        # An invalid input or a mismatch with legacy UI edits must not
                        # bind a fresh version directory and prevent retrying correctly.
                        from yushang_admin import yushang_cli_feed_seed, yushang_cli_saved_feeds
                        from yushang_collector import yushang_startup_sources
                        yushang_sources = yushang_startup_sources(self.yushang_config, self.yushang_args.channel)
                        yushang_cli_saved_feeds(self.yushang_control, yushang_cli_feed_seed(yushang_sources)[-1])
                    _yushang_atomic(yushang_binding, yushang_installation)
                try:
                    yushang_current = _yushang_json(self.yushang_active)
                except FileNotFoundError:
                    yushang_current = self._yushang_install()
                    _yushang_atomic(self.yushang_active, yushang_current)
                yushang_current = self._yushang_recover(yushang_current)
                while not self.yushang_stopping:
                    yushang_run = self._yushang_launch(yushang_current, self.yushang_db, self.yushang_config,
                                                       yushang_trial=False, yushang_work=self.yushang_root)
                    self._yushang_release(yushang_run, yushang_current)
                    while not self.yushang_stopping:
                        yushang_exit = self._yushang_wait()
                        if self.yushang_stopping or yushang_exit != 0 or not (yushang_run / 'request').is_dir():
                            return 0 if self.yushang_stopping else (yushang_exit if yushang_exit > 0 else int(yushang_exit != 0))
                        try:
                            yushang_run, yushang_current = self._yushang_update(yushang_run, yushang_current)
                        except (OSError, ValueError, sqlite3.Error, zipfile.BadZipFile, zlib.error, EOFError,
                                RuntimeError, KeyError, TypeError) as yushang_error:
                            self._yushang_stop()
                            yushang_active = self._yushang_recover(_yushang_json(self.yushang_active))
                            if yushang_active != yushang_current:
                                # Committed even if a subsequent fsync/cleanup reported failure;
                                # never restore a stale backup after business writes could start.
                                raise ValueError('更新已提交，但放行或收尾失败；请重启 supervisor 核查') from yushang_error
                            print(f'采集端更新未启用，恢复原版本（{type(yushang_error).__name__}）', file=sys.stderr, flush=True)
                            break
                return 0
        finally:
            self._yushang_stop()
            for yushang_sig, yushang_handler in yushang_signals.items():
                signal.signal(yushang_sig, yushang_handler)


def yushang_main() -> int:
    yushang_cli = argparse.ArgumentParser(description='Antitone 独立采集端与升级器')
    yushang_cli.add_argument('--versions-dir', type=Path, help='自选私有版本、升级和回滚目录')
    yushang_cli.add_argument('--db', type=Path, help='自选 SQLite 数据库；默认使用系统用户数据目录')
    yushang_cli.add_argument('--config', type=Path, help='自选 JSON；仅全新默认库首次使用随包六源')
    yushang_cli.add_argument('--port', type=int, default=YUSHANG_DEFAULT_PORT, help='默认 8101，0 为临时测试端口')
    yushang_cli.add_argument('--local-only', action='store_true', help='只监听本机')
    yushang_cli.add_argument('--merchant-mode', action='store_true', help='使用独立数据库并在回环地址启用服务商模式')
    yushang_cli.add_argument('--merchant-port', type=int, help='服务商业务回环端口，默认 18102')
    yushang_cli.add_argument('--start-paused', action='store_true', help='先打开后台，不轮询订阅')
    yushang_cli.add_argument('--channel', action='append', default=[], help='显式启用指定国内来源，可重复')
    yushang_cli.add_argument('--list-channels', action='store_true', help='查看国内来源，不启动服务')
    yushang_cli.add_argument('--once', action='store_true', help='使用原命令行模式，只采一轮，不运行服务或升级器')
    yushang_args = yushang_cli.parse_args()
    if not 0 <= yushang_args.port <= 65535:
        yushang_cli.error('--port 必须在 0..65535')
    yushang_base = Path(__file__).resolve().parent
    yushang_mode = os.environ.get('ANTITONE_MERCHANT_MODE', '0')
    if yushang_mode not in ('0', '1'):
        yushang_cli.error('ANTITONE_MERCHANT_MODE 只能为 0 或 1')
    yushang_args.merchant_mode = yushang_args.merchant_mode or yushang_mode == '1'
    if yushang_args.merchant_mode:
        if not yushang_args.db or yushang_args.once:
            yushang_cli.error('服务商模式需要独立 --db 和常驻服务')
        if yushang_args.merchant_port is None:
            try: yushang_args.merchant_port = int(os.environ.get('ANTITONE_MERCHANT_PORT', '18102'))
            except ValueError: yushang_cli.error('服务商端口格式无效')
        if not 0 <= yushang_args.merchant_port <= 65535 or (yushang_args.merchant_port and yushang_args.merchant_port == yushang_args.port):
            yushang_cli.error('请使用不同于管理端口的有效业务端口')
    elif yushang_args.merchant_port is not None:
        yushang_cli.error('指定服务商端口需要启用服务商模式')
    try:
        if yushang_args.list_channels or yushang_args.once:
            if yushang_args.versions_dir is not None:
                yushang_cli.error('--versions-dir 仅用于常驻采集服务')
            from yushang_collector import yushang_main as yushang_cli_main
            return yushang_cli_main()
        yushang_args.yushang_seed = yushang_args.db is None
        yushang_args.db, yushang_default, yushang_args.yushang_legacy_db = yushang_standalone_paths(yushang_args.db, yushang_base)
        if yushang_args.merchant_mode and (yushang_default or yushang_args.db == yushang_args.yushang_legacy_db.resolve() or yushang_args.db == yushang_data_home() / 'news.sqlite3'):
            yushang_cli.error('服务商模式禁止使用个人默认库或旧库')
        yushang_args.yushang_auto_config = yushang_args.config is None
        if yushang_args.yushang_auto_config:
            yushang_args.config = yushang_standalone_config(yushang_args.db, yushang_default)
        yushang_args.yushang_auto_versions = yushang_args.versions_dir is None
        if yushang_args.yushang_auto_versions:
            yushang_args.versions_dir = yushang_args.db.parent / ('releases' if yushang_default else '.' + yushang_args.db.name + '-versions')
            if yushang_args.db == yushang_args.yushang_legacy_db:
                yushang_args.versions_dir = yushang_data_home() / 'legacy-releases'
        return _YushangSupervisor(yushang_args, yushang_base).yushang_run()
    except ValueError as yushang_error:
        print(f'采集端启动或升级失败：{yushang_error}', file=sys.stderr)
        return 1
    except (OSError, sqlite3.Error, zipfile.BadZipFile, zlib.error, EOFError,
            RuntimeError, ImportError, KeyError, TypeError) as yushang_error:
        print(f'采集端启动或升级失败（{type(yushang_error).__name__}）。请检查文件、目录权限与 Python 环境。', file=sys.stderr)
        return 1


if __name__ == '__main__':
    if sys.flags.isolated:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
    raise SystemExit(yushang_main())

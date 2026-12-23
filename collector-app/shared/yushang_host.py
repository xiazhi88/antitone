"""Local Collector service. Its only control channel is the parent's anonymous pipes."""
from __future__ import annotations

import errno
import ipaddress
import json
import logging
import os
from pathlib import Path
import queue
import re
import signal
import socket
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import ExitStack, closing

YUSHANG_ENGINE = Path(__file__).resolve().parents[1] / 'collector'
YUSHANG_PRIVATE = tuple(ipaddress.ip_network(yushang_net) for yushang_net in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))


class YushangLaunchError(Exception):
    pass


def yushang_addresses():
    try:
        if sys.platform == 'darwin':
            yushang_info = subprocess.check_output(['/sbin/ifconfig', '-a'], timeout=2, stderr=subprocess.DEVNULL)
            yushang_ips = re.findall(r'\binet ([0-9.]+)\b', yushang_info.decode('ascii', 'replace'))
        else:
            yushang_ips = [yushang_item[4][0] for yushang_item in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]
        return sorted({str(yushang_ip) for yushang_ip in map(ipaddress.IPv4Address, yushang_ips)
                       if any(yushang_ip in yushang_subnet for yushang_subnet in YUSHANG_PRIVATE)})[:12]
    except (ValueError, OSError, subprocess.SubprocessError):
        return []


def yushang_report(yushang_state, **yushang_data):
    yushang_bytes = (json.dumps({'state': yushang_state, **yushang_data}, separators=(',', ':')) + '\n').encode()
    try:
        os.write(1, yushang_bytes)
        return True
    except OSError:
        return False


def yushang_commands(yushang_queue, yushang_orphan):
    # Plain unbuffered OS reads: an EOF must also shut down the HTTP service.
    yushang_line = bytearray()
    try:
        while True:
            yushang_byte = os.read(0, 1)
            if not yushang_byte or len(yushang_line) > 32:
                break
            if yushang_byte != b'\n':
                yushang_line.extend(yushang_byte)
                continue
            yushang_queue.put(bytes(yushang_line).rstrip(b'\r'))
            yushang_line.clear()
    except OSError:
        pass
    finally:
        yushang_orphan.set()


def yushang_isolate(yushang_event, yushang_args):
    if yushang_event in ('socket.connect', 'socket.sendto', 'socket.sendmsg', 'socket.getaddrinfo',
                         'socket.gethostbyname', 'socket.gethostbyaddr', 'socket.getnameinfo', 'subprocess.Popen', 'os.system'):
        raise PermissionError('offline self-check')
    if yushang_event == 'socket.bind' and yushang_args[1][0] != '127.0.0.1':
        raise PermissionError('loopback only')


def yushang_guard_history(yushang_root, yushang_db, yushang_config):
    # Never downgrade a promoted installation or cross an unfinished upgrade.
    from yushang_updates import YUSHANG_VERSION
    from yushang_supervisor import _yushang_json, _yushang_kind
    yushang_releases = yushang_root / 'releases'
    if os.path.lexists(yushang_releases):
        _yushang_kind(yushang_releases.lstat(), yushang_dir=True, yushang_private=True)
        if os.path.lexists(yushang_releases / 'pending.json'):
            raise YushangLaunchError('data')
        yushang_record = yushang_releases / 'installation.json'
        yushang_active = yushang_releases / 'active.json'
        if os.path.lexists(yushang_record) or os.path.lexists(yushang_active):
            yushang_settings = _yushang_json(yushang_record)
            yushang_version = _yushang_json(yushang_active)
            if (not yushang_db.is_file() or not yushang_config.is_file() or
                yushang_settings['db'] != str(yushang_db) or yushang_settings['config'] != str(yushang_config)
                or yushang_settings['channels'] or yushang_version['version'] != YUSHANG_VERSION
                or yushang_version['envelope'] is not None):
                raise YushangLaunchError('data')
    if yushang_db.exists() and not yushang_config.is_file():
        raise YushangLaunchError('data')
    for yushang_path in (yushang_db, yushang_config):
        if os.path.lexists(yushang_path):
            _yushang_kind(yushang_path.lstat())


def yushang_stop_service(yushang_admin, yushang_detached):
    # Prevent new work while letting accepted work finish. An interactive request
    # can fail closed; EOF cannot return control to an owner that no longer exists.
    yushang_server = yushang_admin.server
    with yushang_server.yushang_write_lock:
        if yushang_server.yushang_upgrading.is_set() and not yushang_detached:
            return False
        yushang_server.yushang_upgrading.set()
    yushang_deadline = time.monotonic() + (120 if yushang_detached else 12)
    yushang_admin.ai.yushang_draining = True
    yushang_admin.push.yushang_draining = True
    yushang_admin.briefing.yushang_draining = True
    try:
        while time.monotonic() < yushang_deadline:
            with yushang_server.yushang_write_lock:
                yushang_busy = bool(yushang_server.yushang_writers)
            with yushang_admin.lock:
                yushang_busy |= bool(yushang_admin.busy or yushang_admin.yushang_close.busy)
            with yushang_admin.ai._yushang_lock:
                yushang_busy |= bool(yushang_admin.ai._yushang_active)
            with yushang_admin.push.lock:
                yushang_busy |= bool(yushang_admin.push.busy)
            if not yushang_busy:
                try:
                    with closing(yushang_admin.hub.yushang_db(yushang_admin.db, yushang_read_only=True)) as yushang_conn:
                        yushang_busy = bool(yushang_conn.execute("SELECT 1 FROM yushang_briefings WHERE status='running' UNION ALL SELECT 1 FROM yushang_ai_jobs WHERE yushang_status='running' UNION ALL SELECT 1 FROM yushang_briefing_retries WHERE status='running' AND julianday(requested_at)>julianday('now','-10 minutes') LIMIT 1").fetchone())
                except sqlite3.Error:
                    yushang_busy = True
            if not yushang_busy:
                yushang_server.yushang_stop.set()
                return True
            time.sleep(.15)
        return yushang_detached
    finally:
        if not yushang_server.yushang_stop.is_set() and not yushang_detached:
            yushang_admin.ai.yushang_draining = False
            yushang_admin.push.yushang_draining = False
            yushang_admin.briefing.yushang_draining = False
            yushang_server.yushang_upgrading.clear()


def yushang_join_workers(yushang_server, yushang_previous):
    # This entire process owns just one instance. Keep its database locks until
    # the HTTP loop and scheduler threads stop using SQLite. The pipe reader
    # belongs to the outer host and must not be joined while stdin is open.
    yushang_server.yushang_stop.set()
    yushang_deadline = time.monotonic() + 15
    while True:
        yushang_pending = [yushang_item for yushang_item in threading.enumerate()
                           if yushang_item not in yushang_previous and yushang_item.is_alive()]
        if not yushang_pending:
            return
        for yushang_item in yushang_pending:
            yushang_remaining = yushang_deadline - time.monotonic()
            if yushang_remaining <= 0:
                raise YushangLaunchError('startup')
            yushang_item.join(min(.2, yushang_remaining))


def yushang_run(yushang_root, yushang_port, yushang_lan, yushang_verify, yushang_orphan):
    import yushang_collector as yushang_core
    import yushang_manager as yushang_mgr
    from yushang_supervisor import _yushang_kind, yushang_admission, yushang_bootstrap_feeds
    from yushang_admin import YushangAdmin, yushang_cli_feed_seed, yushang_cli_saved_feeds

    class YushangBoundServer(yushang_core.YushangServer):
        allow_reuse_address = False

        def server_bind(self):
            yushang_mgr._yushang_exclusive_bind(self.socket)
            super().server_bind()

    if yushang_port and yushang_mgr._yushang_port_busy(yushang_port):
        raise YushangLaunchError('port')
    if not yushang_root.is_absolute() or yushang_root.is_relative_to(YUSHANG_ENGINE):
        raise YushangLaunchError('data')
    if os.name == 'nt' and not os.path.lexists(yushang_root):
        yushang_mgr._yushang_windows_private_root(yushang_root)
    else:
        yushang_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    _yushang_kind(yushang_root.lstat(), yushang_dir=True, yushang_private=True)
    yushang_root = yushang_root.resolve(strict=True)
    yushang_db, yushang_config = yushang_root/'news.sqlite3', yushang_root/'feeds.json'
    yushang_mail = queue.Queue(maxsize=16)
    threading.Thread(target=yushang_commands, args=(yushang_mail, yushang_orphan), daemon=True).start()
    with ExitStack() as yushang_stack:
        try:
            yushang_stack.enter_context(yushang_admission(yushang_db))
        except ValueError as yushang_error:
            raise YushangLaunchError('locked') from yushang_error
        yushang_control = yushang_mgr._yushang_storage(yushang_root/'.news.sqlite3-admin')
        if not yushang_stack.enter_context(yushang_mgr._yushang_lock(yushang_control/'service.lock')):
            raise YushangLaunchError('locked')
        yushang_guard_history(yushang_root, yushang_db, yushang_config)
        if yushang_db.is_file():
            with closing(yushang_core.yushang_db(yushang_db, yushang_read_only=True)) as yushang_existing:
                yushang_core._yushang_check_db_owner(yushang_existing)
        yushang_server = YushangBoundServer(yushang_port, yushang_db, [], lan=yushang_lan)
        yushang_stack.callback(yushang_join_workers, yushang_server, set(threading.enumerate()))
        yushang_stack.enter_context(yushang_server)
        yushang_bootstrap_feeds(yushang_config, yushang_db, YUSHANG_ENGINE, yushang_seed=True)
        yushang_sources = yushang_core.yushang_startup_sources(yushang_config, [])
        yushang_cli_saved_feeds(yushang_control, yushang_cli_feed_seed(yushang_sources)[-1])
        yushang_core.yushang_init_db(yushang_db)
        if yushang_orphan.is_set():
            return
        yushang_stack.callback(yushang_server.yushang_stop.set)
        yushang_admin = YushangAdmin(yushang_server, yushang_core, yushang_sources, start_paused=yushang_verify)
        yushang_server.admin = yushang_admin
        yushang_server.yushang_gateway_ready.set()
        yushang_http = threading.Thread(target=yushang_server.serve_forever, args=(.1,), daemon=True)
        yushang_http.start()
        yushang_stack.callback(yushang_http.join)
        yushang_stack.callback(yushang_server.shutdown)
        yushang_last = None
        yushang_scan = 0
        yushang_addresses_now = []
        while True:
            if not yushang_http.is_alive():
                raise YushangLaunchError('startup')
            if yushang_orphan.is_set():
                yushang_stop_service(yushang_admin, True)
                break
            if yushang_lan and time.monotonic() >= yushang_scan:
                yushang_addresses_now = yushang_addresses()
                yushang_scan = time.monotonic() + 20
            with yushang_admin.lock:
                yushang_status = 'paused' if yushang_admin.paused else 'ready'
            if yushang_last != (yushang_status, yushang_addresses_now):
                if not yushang_report(yushang_status, port=yushang_server.server_port, lan=yushang_lan, addresses=yushang_addresses_now):
                    yushang_orphan.set()
                    continue
                yushang_last = yushang_status, yushang_addresses_now
            try:
                yushang_command = yushang_mail.get(timeout=.4)
            except queue.Empty:
                continue
            yushang_last = None
            if yushang_command == b'stop':
                if yushang_stop_service(yushang_admin, False):
                    yushang_report('stopping')
                    break
                yushang_report('error', code='busy')
            elif yushang_command in (b'pause', b'resume'):
                try:
                    with yushang_admin.lock:
                        yushang_admin.action({'action':'pause', 'paused':yushang_command == b'pause', 'revision':yushang_admin._revision()})
                except (OSError, RuntimeError, sqlite3.Error, ValueError):
                    yushang_report('error', code='command')
            elif yushang_command != b'status':
                yushang_report('error', code='command')
        yushang_server.yushang_stop.set()


def yushang_main():
    if sys.argv[1:] not in ([], ['--verify'], ['--lan']) or not sys.flags.isolated:
        yushang_report('error', code='command')
        return 2
    yushang_verify = sys.argv[1:] == ['--verify']
    if os.name != 'nt':
        os.umask(0o077)
    for yushang_name in list(os.environ):
        if yushang_name.upper().startswith(('ANTITONE_', 'OB_SECRET_')):
            os.environ.pop(yushang_name, None)
    logging.disable(logging.CRITICAL)
    yushang_orphan = threading.Event()
    for yushang_sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(yushang_sig, lambda *_: yushang_orphan.set())
    sys.path.insert(0, str(YUSHANG_ENGINE))
    try:
        import zoneinfo
        if os.name == 'nt':
            zoneinfo.reset_tzpath([str(YUSHANG_ENGINE.parent/'zones')])
        zoneinfo.ZoneInfo('America/New_York')
        from yushang_supervisor import yushang_data_home, YUSHANG_DEFAULT_PORT
        if not ssl.create_default_context().check_hostname:
            raise YushangLaunchError('runtime')
        if yushang_verify:
            sys.addaudithook(yushang_isolate)
            yushang_scratch = tempfile.TemporaryDirectory(prefix='Antitone-check-')
            try:
                yushang_run(Path(yushang_scratch.name)/'Collector', 0, False, True, yushang_orphan)
            finally:
                for yushang_retry in range(6):
                    try:
                        yushang_scratch.cleanup()
                        break
                    except PermissionError as yushang_error:
                        if getattr(yushang_error, 'winerror', 0) != 32 or yushang_retry == 5:
                            raise
                        time.sleep(.1 * (yushang_retry + 1))
        else:
            yushang_run(yushang_data_home(), YUSHANG_DEFAULT_PORT, sys.argv[1:] == ['--lan'], False, yushang_orphan)
        yushang_report('stopped')
        return 0
    except YushangLaunchError as yushang_fault:
        yushang_code = str(yushang_fault)
    except (ImportError, ssl.SSLError, zoneinfo.ZoneInfoNotFoundError):
        yushang_code = 'runtime'
    except OSError as yushang_fault:
        yushang_code = 'port' if yushang_fault.errno == errno.EADDRINUSE or getattr(yushang_fault, 'winerror', 0) == 10048 else 'data'
    except (sqlite3.Error, ValueError, KeyError, TypeError):
        yushang_code = 'data'
    except Exception:
        yushang_code = 'startup'
    yushang_report('error', code=yushang_code)
    return 1


if __name__ == '__main__':
    sys.exit(yushang_main())

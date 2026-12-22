"""One collector and one local operator, with a separate customer authority and gateway."""
from __future__ import annotations

from contextlib import ExitStack, closing
import errno
import os
import secrets
import sqlite3
import threading
import time

import yushang_manager as manager
from yushang_merchant import YushangMerchantError, YushangMerchant
from yushang_shared import YushangShared


def _yushang_gateway(yushang_data):
    if not isinstance(yushang_data,dict):
        raise ValueError('invalid workspace record')
    yushang_port = yushang_data.get('gateway_port')
    if type(yushang_port) is not int or not 1024 <= yushang_port <= 65535:
        raise ValueError('invalid workspace gateway')
    # Old records retain the former port for rollback only. Never bind or dial it.
    if 'admin_port' in yushang_data:
        yushang_legacy = yushang_data['admin_port']
        if type(yushang_legacy) is not int or not 1024 <= yushang_legacy <= 65535 or yushang_legacy == yushang_port:
            raise ValueError('invalid legacy record')
    return yushang_port


def _yushang_workspace_dir(yushang_root):
    manager._yushang_local_item(yushang_root.lstat(), yushang_dir=True)
    yushang_dir = yushang_root/'merchant-workspace'
    if os.name == 'nt':
        manager._yushang_windows_private_root(yushang_dir)
    else:
        yushang_dir.mkdir(mode=0o700,exist_ok=True)
    manager._yushang_local_item(yushang_dir.lstat(),yushang_dir=True)
    if yushang_dir.resolve() != yushang_dir:
        raise ValueError('workspace path changed')
    return yushang_dir


class _YushangAuthority:
    """Only authorization, lease state and the loopback gateway. No second scheduler."""
    def __init__(self, yushang_admin, yushang_db):
        self.yushang_db_path = yushang_db
        self.yushang_merchant = YushangMerchant(yushang_db)
        self.yushang_gateway_ready = threading.Event()
        self.yushang_upgrading = threading.Event()
        self.yushang_writers = 0
        self.yushang_write_lock = threading.Lock()
        self.yushang_manage_port = None
        self.yushang_admin = yushang_admin
        self.csrf = secrets.token_hex(32)

    def yushang_projection(self):
        return YushangShared(self.yushang_admin.db, self.yushang_admin.yushang_shared_keys())


class YushangWorkspace:
    def __init__(self, yushang_admin):
        self.admin = yushang_admin
        self.lock = threading.RLock()
        self.path = yushang_admin.root/'merchant-mode.json'
        self.control = self.resources = None
        self.problem = None
        self.stopping = False

    def _settings(self):
        yushang_saved = manager._yushang_read(self.path,None)
        if yushang_saved is not None:
            if (not isinstance(yushang_saved,dict) or set(yushang_saved) not in (
                    {'enabled','gateway_port'}, {'enabled','admin_port','gateway_port'})
                    or type(yushang_saved['enabled']) is not bool):
                raise ValueError('invalid workspace settings')
            _yushang_gateway(yushang_saved)
        return yushang_saved

    def restore(self):
        # Recovery must never take down personal collection or choose a different port behind a proxy.
        try:
            if (self._settings() or {}).get('enabled'):
                self.enter()
        except (ValueError, OSError, RuntimeError, TypeError):
            self.problem = self.problem or 'workspace_unavailable'

    def info(self):
        with self.lock:
            return dict(running=self.control is not None, problem=self.problem,
                        gateway_port=self.control.yushang_gateway if self.control else None)

    def _close(self):
        if self.control:
            self.control.yushang_gateway_ready.clear()
            self.control.yushang_upgrading.set()
            self.control = None
        if self.resources:
            self.resources.close()
            self.resources = None

    def close(self):
        with self.lock:
            self.stopping = True
            self._close()

    def _authority(self, yushang_stack, yushang_saved):
        yushang_root = _yushang_workspace_dir(self.admin.root)
        yushang_db = yushang_root/'merchant.sqlite3'
        yushang_cfg = manager._yushang_storage(yushang_root/'.merchant.sqlite3-admin')
        # Retain both ownership locks across upgrades from the old two-process mode.
        # The parent's supervisor nonce belongs to the personal database only.
        for yushang_name in ('supervisor.lock','service.lock'):
            if not yushang_stack.enter_context(manager._yushang_lock(yushang_cfg/yushang_name)):
                raise YushangMerchantError(409,'workspace_busy')
        if os.path.lexists(yushang_db):
            manager._yushang_local_item(yushang_db.lstat(),yushang_dir=False)
            with closing(self.admin.hub.yushang_db(yushang_db,yushang_read_only=True)) as yushang_check:
                self.admin.hub._yushang_check_db_owner(yushang_check)
                if (not yushang_check.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='yushang_merchant_customers'").fetchone()
                    or yushang_check.execute('SELECT 1 FROM yushang_api_keys LIMIT 1').fetchone()):
                    raise ValueError('not a merchant database')
        elif yushang_saved or os.path.lexists(yushang_cfg/'instance.json'):
            raise ValueError('merchant database missing')
        else:
            # Retain the on-disk v1 format for rollback. Only authority tables
            # are used; no feeds, articles, AI jobs or personal keys are copied.
            self.admin.hub.yushang_init_db(yushang_db)
        return _YushangAuthority(self.admin,yushang_db)

    def enter(self):
        with self.lock:
            if self.stopping or self.admin.server.yushang_stop.is_set() or self.admin.server.yushang_upgrading.is_set():
                raise YushangMerchantError(409,'workspace_busy')
            if self.control:return self.info()
            try:
                yushang_saved = self._settings()
                yushang_port = _yushang_gateway(yushang_saved) if yushang_saved else 18102
                if yushang_port==self.admin.server.server_port or manager._yushang_port_busy(yushang_port):
                    if yushang_saved:raise YushangMerchantError(409,'port_in_use')
                    yushang_port=0
                with ExitStack() as yushang_stack:
                    yushang_control = self._authority(yushang_stack,yushang_saved)
                    yushang_hub = self.admin.hub
                    yushang_gateway = yushang_stack.enter_context(yushang_hub._YushangMerchantGateway(
                        yushang_control,yushang_port,yushang_hub._YushangMerchantHandler))
                    yushang_control.yushang_gateway = yushang_gateway.server_port
                    if yushang_gateway.server_port==self.admin.server.server_port:raise YushangMerchantError(409,'port_in_use')
                    yushang_thread = threading.Thread(target=yushang_gateway.serve_forever,kwargs={'poll_interval':0.1},daemon=True)
                    yushang_thread.start()
                    yushang_stack.callback(yushang_thread.join)
                    yushang_stack.callback(yushang_gateway.shutdown)
                    if not yushang_saved or not yushang_saved['enabled']:
                        manager._yushang_write(self.path,dict(yushang_saved or {},enabled=True,gateway_port=yushang_gateway.server_port))
                    self.resources = yushang_stack.pop_all()
                    self.control = yushang_control
                    self.problem = None
                    self.control.yushang_gateway_ready.set()
                return self.info()
            except (OSError,RuntimeError,ValueError,TypeError,sqlite3.Error) as yushang_error:
                if isinstance(yushang_error,YushangMerchantError):
                    self.problem = yushang_error.body['error']
                    raise
                self.problem = 'port_in_use' if getattr(yushang_error,'errno',None)==errno.EADDRINUSE else 'workspace_unavailable'
                raise YushangMerchantError(409 if self.problem=='port_in_use' else 503,self.problem) from None

    def disable(self):
        with self.lock:
            yushang_saved = self._settings()
            if not yushang_saved:return self.info()
            yushang_control = self.control
            if yushang_control:
                with yushang_control.yushang_write_lock:
                    if yushang_control.yushang_writers:raise YushangMerchantError(409,'workspace_busy')
                    yushang_control.yushang_upgrading.set()
            try:
                if yushang_control:
                    with yushang_control.yushang_merchant.yushang_transaction(True) as yushang_conn:
                        if yushang_conn.execute('SELECT 1 FROM yushang_merchant_sessions WHERE lease_until>? LIMIT 1',
                                               (int(time.time()),)).fetchone():
                            raise YushangMerchantError(409,'workspace_busy')
                manager._yushang_write(self.path,dict(yushang_saved,enabled=False))
            except Exception:
                if yushang_control:yushang_control.yushang_upgrading.clear()
                raise
            self._close()
            self.problem = None
            return self.info()

    def request(self, yushang_request):
        # The operator sees one collector, but the two tabs have different nonces.
        # No shared data or management endpoints are registered on the customer gateway.
        from yushang_admin import yushang_admin_api
        with self.lock:
            if self.stopping or self.control is None:
                raise YushangMerchantError(503 if self.problem else 404,self.problem or 'workspace_disabled')
            return yushang_admin_api(self.admin,**yushang_request,yushang_authority=self.control)

    def notify(self, yushang_ids):
        # Called only after the owner's commit, also for late AI annotations.
        # Never re-read private story metadata or replay historical hits on opt-in.
        if not yushang_ids or self.control is None:return
        try:
            with self.lock:
                if self.control is None or self.stopping:return
                yushang_store = self.control.yushang_merchant
                with yushang_store.yushang_transaction(True) as yushang_conn:
                    if not yushang_conn.execute('SELECT 1 FROM yushang_merchant_rules WHERE yushang_enabled=1 LIMIT 1').fetchone():return
                yushang_keys = self.admin.yushang_shared_keys()
                if not yushang_keys:return
                yushang_hub = self.admin.hub
                yushang_view = YushangShared(self.admin.db,yushang_keys)
                with closing(yushang_view.connect()) as yushang_src, yushang_store.yushang_transaction() as yushang_dst:
                    for yushang_id in yushang_ids:
                        yushang_row=yushang_src.execute(yushang_hub._YUSHANG_JOIN+' WHERE n.yushang_id=?',(yushang_id,)).fetchone()
                        if yushang_row is None:continue
                        yushang_item=yushang_hub._yushang_public_item(yushang_row,yushang_row['yushang_story_id'],yushang_row['yushang_story_title'])
                        yushang_hub.yushang_signal_ingest(yushang_dst,yushang_item,yushang_merchant=True,
                            yushang_source_key=yushang_row['push_source'])
        except Exception as yushang_error:
            self.admin.hub._YUSHANG_LOG.warning('customer alert skipped: %s',type(yushang_error).__name__)

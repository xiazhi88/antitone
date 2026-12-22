"""Release authority belongs to this collector. Reads never check a feed or approve a release."""
from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone, timedelta
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import ssl
import tempfile
import threading
import time
from urllib.parse import urlsplit

YUSHANG_VERSION = '1.0.0'
YUSHANG_API = 1
YUSHANG_FEED = 'https://antione.cc/updates/stable.json'
_YUSHANG_KEY = Path(__file__).with_name('yushang_release_key.txt')
_YUSHANG_VERSION = re.compile(r'(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}')
_YUSHANG_HASH = re.compile('[0-9a-f]{64}')
_YUSHANG_PREFIX = bytes.fromhex('3031300d060960864801650304020105000420')
_YUSHANG_MAX = 64000
_YUSHANG_OS = {'darwin-aarch64': '.pkg', 'windows-x86_64': '.msi'}


def _now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def _version(value):
    if not isinstance(value, str) or not _YUSHANG_VERSION.fullmatch(value):
        raise ValueError('版本号必须为三段数字')
    return tuple(map(int, value.split('.')))


def _require(ok):
    if not ok:
        raise ValueError('版本清单不符合规范')


def _public_key():
    try:
        if _YUSHANG_KEY.is_symlink():
            return None
        value = _YUSHANG_KEY.read_text(encoding='ascii').strip()
        if re.fullmatch(r'[89a-f][0-9a-f]{766}[13579bdf]', value):
            return int(value, 16)
    except (OSError, UnicodeError):
        pass
    return None


def _unique(pairs):
    result = dict(pairs)
    _require(len(result) == len(pairs))
    return result


def _package(package, suffix):
    _require(isinstance(package, dict) and set(package) == {'url', 'sha256', 'bytes'})
    url = package['url']
    _require(isinstance(url, str) and len(url) <= 1024 and url.endswith(suffix))
    _require(re.fullmatch(r'https://(?:antione\.cc/updates/|github\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/releases/download/)[A-Za-z0-9_./-]+', url))
    _require(all(x not in ('', '.', '..') for x in urlsplit(url).path.split('/')[1:]))
    _require(type(package['bytes']) is int and 0 < package['bytes'] <= (32*1024*1024 if suffix == '.zip' else 1024**3))
    _require(isinstance(package['sha256'], str) and _YUSHANG_HASH.fullmatch(package['sha256']))


def yushang_validate_document(doc):
    _require(isinstance(doc, dict) and set(doc) == {'schema', 'release', 'collector', 'desktop'})
    _require(doc['schema'] == 'antitone.release/v1')
    _version(doc['release'])
    c, d = doc['collector'], doc['desktop']
    _require(isinstance(c, dict) and set(c) in ({'version', 'api'}, {'version', 'api', 'package'}))
    _require(isinstance(d, dict) and set(d) == {'version', 'api', 'min_collector', 'notes', 'packages'})
    _require(_version(c['version']) >= _version(d['min_collector']))
    _version(d['version'])
    _require(type(c['api']) is int and type(d['api']) is int and 1 <= c['api'] == d['api'] <= 65535)
    _require(isinstance(d['notes'], str) and len(d['notes'].encode('utf-8')) <= 8192)
    _require(isinstance(d['packages'], dict) and d['packages'] and set(d['packages']) <= set(_YUSHANG_OS))
    for platform, pkg in d['packages'].items():
        _package(pkg, _YUSHANG_OS[platform])
    if 'package' in c:
        _package(c['package'], '.zip')
    return doc


def yushang_verify(envelope):
    """RSA-3072 / e=65537, strict EMSA-PKCS1-v1_5 comparison over exact UTF-8 bytes."""
    modulus = _public_key()
    if not modulus:
        raise ValueError('当前构建未配置发布公钥')
    _require(isinstance(envelope, dict) and set(envelope) == {'payload', 'signature'})
    _require(isinstance(envelope['payload'], str) and isinstance(envelope['signature'], str))
    raw = envelope['payload'].encode('utf-8')
    _require(0 < len(raw) <= 24576 and re.fullmatch('[0-9a-f]{768}', envelope['signature']))
    signature = int(envelope['signature'], 16)
    tail = _YUSHANG_PREFIX + hashlib.sha256(raw).digest()
    expected = b'\x00\x01' + b'\xff' * (384 - 3 - len(tail)) + b'\x00' + tail
    if signature >= modulus or not hmac.compare_digest(pow(signature, 65537, modulus).to_bytes(384, 'big'), expected):
        raise ValueError('发布签名校验失败')
    return yushang_validate_document(json.loads(raw, object_pairs_hook=_unique))


def _fetch(url, limit):
    # Both allowed hosts are fixed by the build or an authenticated release. Never forward credentials.
    from yushang_packs import _YushangPinnedHTTPS, _yushang_remaining
    from yushang_delivery import _yushang_addresses
    parts = urlsplit(url)
    if parts.scheme != 'https' or parts.netloc not in ('antione.cc', 'github.com') or parts.query or parts.fragment:
        raise ValueError('发布地址不可用')
    deadline = time.monotonic() + (90 if limit > _YUSHANG_MAX else 15)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    addresses = _yushang_addresses(parts.hostname, None, deadline)
    with closing(_YushangPinnedHTTPS(parts.hostname, addresses, context, deadline)) as conn:
        conn.request('GET', parts.path, headers={'Accept-Encoding':'identity', 'Connection':'close'})
        with conn.getresponse() as reply:
            if reply.status != 200 or reply.getheader('Content-Encoding','identity') != 'identity':
                raise ValueError('发布地址未返回可验证的直连文件')
            if reply.length is not None and reply.length > limit:
                raise ValueError('更新文件过大')
            data = bytearray()
            while len(data) <= limit:
                _yushang_remaining(deadline)
                chunk = reply.read1(min(65536, limit + 1 - len(data)))
                if not chunk:
                    if reply.length not in (None, 0):
                        raise ValueError('更新文件不完整')
                    return bytes(data)
                data.extend(chunk)
    raise ValueError('更新文件过大')


def _matches(doc):
    return doc['collector']['version'] == YUSHANG_VERSION and doc['collector']['api'] == YUSHANG_API


def _summary(doc):
    return dict(release=doc['release'], collector=doc['collector']['version'], desktop=doc['desktop']['version'])


def yushang_public_version(server):
    updates = getattr(getattr(server, 'admin', None), 'updates', None)
    if not updates:
        return dict(collector=YUSHANG_VERSION, api=YUSHANG_API, ready=False, desktop=None)
    return updates.public()


class YushangUpdates:
    def __init__(self, admin):
        import yushang_manager as manager
        self.admin, self.server, self.manager = admin, admin.server, manager
        self.lock = threading.RLock()
        self.stop = self.server.yushang_stop
        self.path = admin.root / 'release-state.json'
        self.candidate = self.envelope = self.active = self.active_envelope = None
        self.supervised = False
        self.configured = bool(_public_key())
        self.status = 'idle' if self.configured else 'unconfigured'
        self.message = '尚未检查更新' if self.configured else '当前构建尚未接入签名发布通道'
        self.mode = 'managed' if admin.managed else 'source'
        self.checked_at = None
        self.history = []
        self.available = False
        self.next_check = 0
        self.busy = False
        self.blocked = False
        self.started = False
        self.last_probe = -100.0
        self.health = False
        # Installation mode is independent of enrollment in a signing channel.
        from yushang_supervisor import yushang_managed
        self.supervised = yushang_managed(admin.db)
        if not admin.managed and self.supervised:
            self.mode = 'standalone'
        if not self.configured:
            return
        try:
            saved = manager._yushang_read(self.path, {})
            self.history = saved.get('history', [])[:30]
            _require(isinstance(self.history,list) and all(isinstance(row,dict) and set(row)=={'release','at','status','message'} for row in self.history))
            signed = saved.get('approved')
            if signed:
                self.active = yushang_verify(signed)
                self.active_envelope = signed
        except Exception:
            self.blocked = True
            self.status, self.message = 'blocked', '已保存的版本记录无法验证，请检查备份与签名配置'

    def _probe(self):
        if self.stop.is_set() or self.server.yushang_upgrading.is_set():
            return False
        if time.monotonic() - self.last_probe < 20:
            return self.health
        try:
            with closing(self.admin.hub.yushang_db(self.admin.db, yushang_read_only=True)) as db:
                if self.last_probe < 0 and db.execute('PRAGMA quick_check(1)').fetchone()[0] != 'ok':
                    return False
                for table in ('yushang_news', 'yushang_api_keys', 'yushang_ai_settings', 'yushang_briefings'):
                    db.execute('SELECT 1 FROM ' + table + ' LIMIT 1').fetchone()
            self.health = True
        except (sqlite3.Error, OSError, ValueError):
            self.health = False
        self.last_probe = time.monotonic()
        return self.health

    def start(self):
        with self.lock:
            if self.started or self.blocked or not self.configured:
                return
            self.started = True
            if self.supervised:
                try:
                    from yushang_supervisor import yushang_promoted
                    promoted = yushang_promoted(self.admin.db)
                    if promoted:
                        doc = yushang_verify(promoted)
                        if _matches(doc) and self._newer(doc) and self._probe():
                            self._activate(doc, promoted)
                except Exception:
                    self.status, self.message = 'failed', '新版本的启动确认未通过，未放行新桌面'
            if self.history and self.history[0].get('status') == 'applying':
                self.message = '上次升级未完成或已回退；未放行新桌面'
                self.status = 'failed'
                self._save('failed',self.history[0]['release'],self.message)
            threading.Thread(target=self._watch, daemon=True, name='yushang-release-check').start()

    def _watch(self):
        # Only the collector polls the official feed. Manual check never silently approves a release.
        while not self.stop.wait(25):
            if time.monotonic() >= self.next_check:
                try:
                    self.action({'action':'check'})
                except ValueError:
                    pass

    def _newer(self, doc):
        if self.active:
            if _version(doc['release']) <= _version(self.active['release']):
                return False
            if _version(doc['desktop']['version']) < _version(self.active['desktop']['version']):
                return False
        return _version(doc['collector']['version']) >= _version(YUSHANG_VERSION)

    def _kind(self, doc):
        if _matches(doc):
            return 'approve'
        if self.supervised and doc['collector']['api'] == YUSHANG_API and doc['collector'].get('package') and _version(doc['collector']['version']) > _version(YUSHANG_VERSION):
            return 'upgrade'
        return 'manual'

    def public(self):
        with self.lock:
            ready = not self.blocked and self._probe()
            allowed = ready and self.active and _matches(self.active)
            return dict(collector=YUSHANG_VERSION, api=YUSHANG_API, ready=ready,
                        desktop=self.active_envelope if allowed else None)

    def state(self):
        with self.lock:
            preview = None
            if self.candidate:
                doc = self.candidate
                preview = dict(**_summary(doc), notes=doc['desktop']['notes'], platforms=sorted(doc['desktop']['packages']),
                               action=self._kind(doc), bytes=doc['collector'].get('package', {}).get('bytes',0))
            return dict(configured=self.configured, mode=self.mode, current=YUSHANG_VERSION, api=YUSHANG_API,
                        status=self.status, message=self.message, checked_at=self.checked_at,
                        active=_summary(self.active) if self.active and _matches(self.active) and not self.blocked else None,
                        candidate=preview, history=list(self.history))

    def _save(self, status, release, message, approved=None):
        entry = dict(at=_now(), status=status, release=release, message=message)
        history = [entry] + self.history[:29]
        self.manager._yushang_write(self.path, {'approved':approved or self.active_envelope,'history':history})
        self.history = history

    def _activate(self, doc, envelope):
        if not _matches(doc) or not self._newer(doc) or not self._probe():
            raise ValueError('正在运行的采集端未通过兼容与健康检查')
        message = '已验证当前采集端，配套桌面版本已放行'
        self._save('released', doc['release'], message, envelope)
        self.active, self.active_envelope = doc, envelope
        self.candidate = self.envelope = None
        self.available = False
        self.status, self.message = 'released', message

    def _check(self):
        envelope = json.loads(_fetch(YUSHANG_FEED, _YUSHANG_MAX).decode('utf-8'), object_pairs_hook=_unique)
        doc = yushang_verify(envelope)
        with self.lock:
            if self.active and self.active['release'] == doc['release'] and self.active_envelope != envelope:
                raise ValueError('同一批次内容发生变化，未应用')
            if not self._newer(doc):
                self.status, self.message = 'current', '没有更高且兼容的可用批次'
                return
            if doc['collector']['version'] == YUSHANG_VERSION and doc['collector']['api'] != YUSHANG_API:
                raise ValueError('采集端协议与清单不匹配')
            self.candidate, self.envelope = doc, envelope
            self.available = True
            self.status, self.message = 'available', '发现已签名的更新，等待管理员确认'
        try:
            self.admin.push.yushang_release_notice(**_summary(doc))
        except (OSError,sqlite3.Error):
            pass

    def _drain(self):
        admin, server = self.admin, self.server
        with server.yushang_write_lock:
            server.yushang_upgrading.set()
        with admin.ai._yushang_lock:
            admin.ai.yushang_draining = True
        with admin.push.lock:
            admin.push.yushang_draining = True
        admin.briefing.yushang_draining = True
        end = time.monotonic() + 90
        while not self.stop.wait(.25) and time.monotonic() < end:
            with server.yushang_write_lock:
                if server.yushang_writers:
                    continue
            with admin.lock:
                if admin.busy or getattr(getattr(admin, 'yushang_close', None), 'busy', False):
                    continue
            with admin.ai._yushang_lock:
                if admin.ai._yushang_active:
                    continue
            with admin.push.lock:
                if admin.push.busy:
                    continue
            with closing(admin.hub.yushang_db(admin.db)) as db:
                db.execute('BEGIN IMMEDIATE')
                if db.execute("SELECT 1 FROM yushang_briefings WHERE status='running' UNION ALL SELECT 1 FROM yushang_ai_jobs WHERE yushang_status='running' LIMIT 1").fetchone():
                    continue
                if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='yushang_briefing_retries'").fetchone() and db.execute(
                        "SELECT 1 FROM yushang_briefing_retries WHERE status='running' AND julianday(requested_at)>julianday('now','-10 minutes') LIMIT 1").fetchone():
                    continue
                minute = datetime.now(timezone(timedelta(hours=8)))
                for (clock,) in db.execute('SELECT time FROM yushang_briefing_settings WHERE enabled=1'):
                    hh, mm = map(int, clock.split(':'))
                    if (hh * 60 + mm - minute.hour * 60 - minute.minute) % 1440 <= 5:
                        raise ValueError('临近简报调度，请稍后再试')
            return
        raise ValueError('任务仍在运行，已取消本次升级')

    def _upgrade(self, doc, envelope):
        db = self.admin.db
        package = doc['collector']['package']
        if shutil.disk_usage(db.parent).free < db.stat().st_size*4 + package['bytes']*3 + 256*1024**2:
            raise ValueError('磁盘空间不足')
        data = _fetch(package['url'], package['bytes'])
        if len(data) != package['bytes'] or hashlib.sha256(data).hexdigest() != package['sha256']:
            raise ValueError('采集安装包校验失败')
        with tempfile.TemporaryDirectory(dir=self.admin.root) as directory:
            archive = Path(directory)/'release.zip'
            with archive.open('xb') as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            archive.chmod(0o600)
            self._handoff(doc, envelope, archive)

    def _handoff(self, doc, envelope, archive):
        from yushang_supervisor import yushang_submit
        db = self.admin.db
        handed = False
        try:
            self._drain()
            if self.stop.is_set():
                raise ValueError('服务正在停止')
            self._save('applying', doc['release'], '交由独立升级器备份并检查；仅启动成功后放行')
            yushang_submit(db, envelope, archive)
            handed = True
            self.stop.set()
            if not self.admin.managed:self.server.shutdown()
        finally:
            if not handed:
                self.admin.ai.yushang_draining = self.admin.push.yushang_draining = self.admin.briefing.yushang_draining = False
                self.server.yushang_upgrading.clear()

    def _worker(self, action, envelope):
        try:
            if action == 'check':
                self._check()
            else:
                doc = yushang_verify(envelope)
                if self._kind(doc) == 'approve':
                    with self.lock:
                        self._activate(doc, envelope)
                elif self._kind(doc) == 'upgrade' and self._newer(doc):
                    self._upgrade(doc, envelope)
                else:
                    raise ValueError('当前安装方式需要手动更新')
        except Exception:
            with self.lock:
                self.status = 'failed'
                self.message = ('未取得可信版本清单，请检查网络、版本和签名' if action == 'check' else
                                '升级未完成，请检查空间、运行任务、安装包与备份。未放行新桌面')
                if action == 'apply':
                    try:
                        self._save('failed', self.candidate['release'], self.message)
                    except Exception:
                        pass
        finally:
            with self.lock:
                self.busy = False
                if action == 'check':
                    self.checked_at = _now()
                    self.next_check = time.monotonic() + (3600 if self.status == 'failed' else 21600)

    def action(self, body):
        with self.lock:
            if self.stop.is_set() or self.busy:
                raise ValueError('更新操作进行中，请稍后刷新')
            if not self.configured or self.blocked:
                raise ValueError('尚无可用的可信发布通道')
            action = body.get('action')
            if action == 'check' and set(body) == {'action'}:
                self.status, self.message = 'checking', '正在检查签名发布清单'
                self.available = False
                self.candidate = self.envelope = None
            elif (action == 'apply' and set(body) == {'action','release','confirm'} and body.get('confirm') is True
                  and self.candidate and body['release'] == self.candidate['release']):
                if self._kind(self.candidate) == 'manual':
                    raise ValueError('请先按当前部署方式升级采集程序')
                self.status, self.message = 'applying', '正在核验版本并等待运行任务结束'
            else:
                raise ValueError('请重新检查版本并确认本次变更')
            self.busy = True
            try:
                threading.Thread(target=self._worker, args=(action, self.envelope), daemon=True, name='yushang-release').start()
            except RuntimeError:
                self.status, self.busy = 'failed', False
                raise
            return self.state()

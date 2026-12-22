"""Offline supervisor tests with synthetic releases, databases and child processes."""
from __future__ import annotations

from argparse import Namespace
from contextlib import closing
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import stat
import sys
import tempfile
import time
import types
import unittest
from unittest.mock import patch
import warnings
import zipfile

import yushang_supervisor as yushang_sup

_YUSHANG_FAKE_MANAGER = '''
from contextlib import contextmanager
import os
@contextmanager
def _yushang_lock(yushang_path, yushang_timeout=0):
    yield True
'''
_YUSHANG_FAKE_COLLECTOR = '''
from argparse import ArgumentParser
from contextlib import closing
import json
from pathlib import Path
import socket
import sqlite3
import time
from yushang_supervisor import yushang_barrier, yushang_managed, yushang_promoted, yushang_ready, yushang_submit, yushang_trial
YUSHANG_VERSION = {version!r}
yushang_parser = ArgumentParser()
yushang_parser.add_argument('--db', type=Path)
yushang_parser.add_argument('--config', type=Path)
yushang_parser.add_argument('--port', type=int)
yushang_parser.add_argument('--local-only', action='store_true')
yushang_parser.add_argument('--start-paused', action='store_true')
yushang_parser.add_argument('--channel', action='append')
yushang_args = yushang_parser.parse_args()
yushang_db = yushang_args.db
with socket.socket() as yushang_sock:
    yushang_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    yushang_sock.bind(('127.0.0.1', yushang_args.port))
    yushang_sock.listen()
    yushang_port = yushang_sock.getsockname()[1]
    with closing(sqlite3.connect(yushang_db)) as yushang_conn, yushang_conn:
        yushang_conn.execute('CREATE TABLE IF NOT EXISTS observations (value TEXT)')
        if YUSHANG_VERSION != '0.11.1':
            yushang_conn.execute('CREATE TABLE IF NOT EXISTS migrated (version TEXT)')
        if {live_fail!r} and not yushang_trial(yushang_db):
            yushang_conn.execute('DROP TABLE observations')
    yushang_barrier(yushang_db, YUSHANG_VERSION, yushang_port)
    assert yushang_promoted(yushang_db) is None
    assert json.loads(yushang_args.config.read_text()) == {{'sources': []}}
    if yushang_trial(yushang_db):
        assert yushang_args.local_only and yushang_args.start_paused and not yushang_managed(yushang_db)
        assert not __import__('os').environ.get('YUSHANG_TEST_SERVICE_SECRET')
        try:
            socket.create_connection(('127.0.0.1', 1))
        except PermissionError:
            pass
        else:
            raise AssertionError('trial outbound guard not applied')
    if {fail_before_ready!r} or ({live_fail!r} and not yushang_trial(yushang_db)):
        raise SystemExit(7)
    yushang_ready(yushang_db, YUSHANG_VERSION, yushang_port)
    assert not yushang_trial(yushang_db) and yushang_managed(yushang_db)
    yushang_result = yushang_promoted(yushang_db)
    (yushang_db.parent / 'reported.json').write_text(json.dumps({{'version': YUSHANG_VERSION, 'envelope': yushang_result}}))
    yushang_command = yushang_db.parent / 'submit.json'
    for yushang_count in range(300):
        if yushang_command.exists():
            yushang_request = json.loads(yushang_command.read_text())
            yushang_command.unlink()
            yushang_submit(yushang_db, yushang_request['envelope'], Path(yushang_request['archive']))
            raise SystemExit(0)
        time.sleep(0.02)
'''


def _yushang_collect(yushang_version, *, yushang_trial_failure=False, yushang_live_failure=False):
    return _YUSHANG_FAKE_COLLECTOR.format(version=yushang_version, fail_before_ready=yushang_trial_failure,
                                          live_fail=yushang_live_failure).encode()


def _yushang_mock_verify(yushang_envelope):
    if yushang_envelope.get('signature') != 'mock-accepted':
        raise ValueError('synthetic signature rejected')
    return yushang_envelope['document']


def _yushang_package(yushang_data):
    return dict(bytes=len(yushang_data), sha256=hashlib.sha256(yushang_data).hexdigest(),
                url='https://antione.cc/updates/synthetic.zip')


class YushangSupervisorTests(unittest.TestCase):
    def setUp(self):
        self.yushang_tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.yushang_tmp.cleanup)
        self.yushang_root = Path(self.yushang_tmp.name).resolve()
        self.yushang_base = self.yushang_root / 'bootstrap'
        self.yushang_base.mkdir()
        self.yushang_db = self.yushang_root / 'collector.sqlite3'
        self.yushang_config = self.yushang_root / 'config.json'
        self.yushang_config.write_text('{"sources": []}', encoding='utf-8')
        self.yushang_code = Path(yushang_sup.__file__).read_bytes()
        self.yushang_files = {
            'yushang_supervisor.py': self.yushang_code,
            'yushang_collector.py': _yushang_collect('0.11.1'),
            'yushang_manager.py': _YUSHANG_FAKE_MANAGER.encode(),
            'yushang_updates.py': b'YUSHANG_VERSION = "0.11.1"\nYUSHANG_API = 1\n',
            'yushang_release_key.txt': b'\n',
            'default-feeds.json': b'{"sources": []}',
        }
        for yushang_name, yushang_data in self.yushang_files.items():
            (self.yushang_base / yushang_name).write_bytes(yushang_data)
        self.yushang_mock = types.ModuleType('yushang_updates')
        self.yushang_mock.YUSHANG_VERSION = '0.11.1'
        self.yushang_mock.YUSHANG_API = 1
        self.yushang_mock.yushang_verify = _yushang_mock_verify
        self.enterContextIfAvailable(patch.dict(sys.modules, yushang_updates=self.yushang_mock))
        self.enterContextIfAvailable(patch.dict(os.environ, YUSHANG_TEST_SERVICE_SECRET='synthetic-not-a-secret'))
        with socket.socket() as yushang_sock:
            yushang_sock.bind(('127.0.0.1', 0))
            yushang_port = yushang_sock.getsockname()[1]
        yushang_args = Namespace(db=self.yushang_db, config=self.yushang_config, versions_dir=self.yushang_root / 'versions',
                                 port=yushang_port, local_only=True, start_paused=True, channel=[])
        self.yushang_app = yushang_sup._YushangSupervisor(yushang_args, self.yushang_base)
        self.addCleanup(self.yushang_app._yushang_stop)

    def enterContextIfAvailable(self, yushang_context):
        # unittest.TestCase.enterContext is only available in Python 3.11+.
        self.addCleanup(yushang_context.stop)
        return yushang_context.start()

    def _yushang_zip(self, yushang_files, *, yushang_extra=(), yushang_deflated=False):
        yushang_buffer = io.BytesIO()
        with warnings.catch_warnings(), zipfile.ZipFile(yushang_buffer, 'w',
                zipfile.ZIP_DEFLATED if yushang_deflated else zipfile.ZIP_STORED) as yushang_zip:
            warnings.filterwarnings('ignore', message='Duplicate name:.*')
            for yushang_file, yushang_data in [*yushang_files.items(), *yushang_extra]:
                yushang_zip.writestr(yushang_file, yushang_data)
        return yushang_buffer.getvalue()

    def _yushang_request(self, yushang_run, *, yushang_version='0.12.0', yushang_release='1.0.0',
                        yushang_trial_failure=False, yushang_live_failure=False, yushang_signature='mock-accepted',
                        yushang_bad_hash=False):
        yushang_members = dict(self.yushang_files)
        yushang_members['yushang_collector.py'] = _yushang_collect(yushang_version, yushang_trial_failure=yushang_trial_failure,
                                                                yushang_live_failure=yushang_live_failure)
        yushang_data = self._yushang_zip(yushang_members)
        yushang_archive = self.yushang_root / 'synthetic.zip'
        yushang_archive.write_bytes(yushang_data)
        yushang_package = _yushang_package(yushang_data)
        if yushang_bad_hash:
            yushang_package['sha256'] = '0' * 64
        yushang_envelope = dict(signature=yushang_signature, document=dict(schema='antitone.release/v1',
                                release=yushang_release, collector=dict(api=1, version=yushang_version,
                                package=yushang_package), desktop={}))
        yushang_tmp = self.yushang_root / 'submit.tmp'
        yushang_tmp.write_text(json.dumps(dict(envelope=yushang_envelope, archive=str(yushang_archive))), encoding='utf-8')
        yushang_tmp.replace(self.yushang_root / 'submit.json')
        self.assertEqual(self.yushang_app.yushang_process.wait(timeout=5), 0)
        self.assertEqual(yushang_sup._yushang_json(yushang_run / 'request' / 'envelope.json'), yushang_envelope)
        return yushang_envelope

    def _yushang_old(self):
        yushang_app = self.yushang_app
        yushang_pointer = yushang_app._yushang_install()
        yushang_sup._yushang_atomic(yushang_app.yushang_active, yushang_pointer)
        yushang_run = yushang_app._yushang_launch(yushang_pointer, self.yushang_db, self.yushang_config,
                                                yushang_trial=False, yushang_work=self.yushang_root)
        self.assertFalse((yushang_run / 'go.json').exists())
        yushang_app._yushang_release(yushang_run, yushang_pointer)
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn, yushang_conn:
            yushang_conn.execute('PRAGMA journal_mode=WAL')
            yushang_conn.execute("INSERT INTO observations VALUES ('existing')")
        return yushang_run, yushang_pointer

    def _yushang_value(self):
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn:
            return yushang_conn.execute('SELECT value FROM observations').fetchall()

    def _yushang_report(self, yushang_version):
        yushang_deadline = time.monotonic() + 3
        while time.monotonic() < yushang_deadline:
            try:
                yushang_value = json.loads((self.yushang_root / 'reported.json').read_text())
                if yushang_value['version'] == yushang_version:
                    return yushang_value
            except (ValueError, FileNotFoundError):
                pass
            time.sleep(0.02)
        self.fail('no readiness report for the expected version')

    def test_yushang_success(self):
        yushang_app = self.yushang_app
        yushang_run, yushang_pointer = self._yushang_old()
        yushang_envelope = self._yushang_request(yushang_run)
        self.assertEqual(self._yushang_report('0.11.1')['envelope'], None)
        yushang_sup._yushang_atomic(yushang_app.yushang_admin / 'release-state.json', dict(synthetic=True))
        yushang_live, yushang_new = yushang_app._yushang_update(yushang_run, yushang_pointer)
        self.assertEqual(yushang_sup._yushang_json(yushang_app.yushang_active), yushang_new)
        self.assertTrue((yushang_live / 'go.json').exists())
        self.assertEqual(self._yushang_report('0.12.0')['envelope'], yushang_envelope)
        self.assertEqual(self._yushang_value(), [('existing',)])
        self.assertFalse(yushang_app.yushang_pending.exists())
        yushang_backup = yushang_app.yushang_backups / yushang_new['id']
        self.assertEqual((yushang_backup / 'config.json').read_bytes(), self.yushang_config.read_bytes())
        self.assertTrue(yushang_sup._yushang_json(yushang_backup / 'release-state.json')['synthetic'])
        self.assertTrue((yushang_backup / 'backup.sqlite3').is_file())
        self.assertEqual((self.yushang_base / 'yushang_collector.py').read_bytes(), self.yushang_files['yushang_collector.py'])
        yushang_app._yushang_stop()
        yushang_modified = yushang_app._yushang_code(yushang_new) / 'yushang_collector.py'
        yushang_modified.write_bytes(yushang_modified.read_bytes() + b'\n')
        with self.assertRaises(ValueError):
            yushang_app._yushang_code(yushang_new)

    def test_yushang_signature_hash_and_replay(self):
        yushang_app = self.yushang_app
        for yushang_options in (dict(yushang_signature='invalid'), dict(yushang_bad_hash=True), dict(yushang_version='0.11.1')):
            with self.subTest(yushang_options=yushang_options):
                yushang_run, yushang_pointer = self._yushang_old()
                self._yushang_request(yushang_run, **yushang_options)
                with self.assertRaises(ValueError):
                    yushang_app._yushang_update(yushang_run, yushang_pointer)
                self.assertEqual(yushang_sup._yushang_json(yushang_app.yushang_active), yushang_pointer)
                self.assertEqual(list(yushang_app.yushang_backups.iterdir()), [])

    def test_yushang_failed_trial_does_not_modify_live_db(self):
        yushang_app = self.yushang_app
        yushang_run, yushang_pointer = self._yushang_old()
        self._yushang_request(yushang_run, yushang_trial_failure=True)
        with self.assertRaisesRegex(ValueError, '就绪前退出'):
            yushang_app._yushang_update(yushang_run, yushang_pointer)
        self.assertFalse(yushang_app.yushang_pending.exists())
        self.assertEqual(self._yushang_value(), [('existing',)])
        with closing(sqlite3.connect(self.yushang_db)) as yushang_conn:
            self.assertIsNone(yushang_conn.execute("SELECT 1 FROM sqlite_master WHERE name='migrated'").fetchone())

    def test_yushang_live_failure_rolls_back_and_old_starts(self):
        yushang_app = self.yushang_app
        yushang_run, yushang_pointer = self._yushang_old()
        self._yushang_request(yushang_run, yushang_live_failure=True)
        with self.assertRaisesRegex(ValueError, '就绪前退出'):
            yushang_app._yushang_update(yushang_run, yushang_pointer)
        self.assertTrue(yushang_app.yushang_pending.exists())
        yushang_app._yushang_recover(yushang_sup._yushang_json(yushang_app.yushang_active))
        self.assertFalse(yushang_app.yushang_pending.exists())
        self.assertEqual(self._yushang_value(), [('existing',)])
        yushang_old = yushang_app._yushang_launch(yushang_pointer, self.yushang_db, self.yushang_config,
                                                yushang_trial=False, yushang_work=self.yushang_root)
        yushang_app._yushang_release(yushang_old, yushang_pointer)
        self.assertIsNone(self._yushang_report('0.11.1')['envelope'])

    def test_yushang_zip_policy(self):
        yushang_link = zipfile.ZipInfo('yushang_link.py')
        yushang_link.create_system = 3
        yushang_link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for yushang_extra in ([('../yushang_out.py', b'x')], [('dir/yushang_out.py', b'x')],
                              [('yushang_Up.py', b'x')], [('yushang_collector.py', b'collision')],
                              [(yushang_link, b'yushang_collector.py')], [('yushang_bomb.txt', b'Z' * (2 * 1024**2))],
                              [('start.sh', b'installer only')], [('start.bat', b'installer only')],
                              [('README.md', b'installer only')]):
            with self.subTest(yushang_entry=yushang_extra[0][0]):
                yushang_data = self._yushang_zip(self.yushang_files, yushang_extra=yushang_extra, yushang_deflated=True)
                yushang_archive = self.yushang_root / 'bad.zip'
                yushang_archive.write_bytes(yushang_data)
                if os.name != 'nt':
                    yushang_archive.chmod(0o600)
                yushang_target = self.yushang_root / 'new-code'
                yushang_target.mkdir(exist_ok=True)
                with self.assertRaises(ValueError):
                    yushang_sup._yushang_archive(yushang_archive, _yushang_package(yushang_data), yushang_target, yushang_extract=True)
                self.assertEqual(list(yushang_target.iterdir()), [])

    def test_yushang_source_and_admission(self):
        self.assertFalse(yushang_sup.yushang_managed(self.yushang_db))
        self.assertFalse(yushang_sup.yushang_trial(self.yushang_db))
        self.assertIsNone(yushang_sup.yushang_promoted(self.yushang_db))
        self.assertIsNone(yushang_sup.yushang_barrier(self.yushang_db, '0.11.1', 1))
        self.assertIsNone(yushang_sup.yushang_ready(self.yushang_db, '0.11.1', 1))
        with self.assertRaises(ValueError):
            yushang_sup.yushang_submit(self.yushang_db, {}, self.yushang_root / 'absent')
        with yushang_sup.yushang_admission(self.yushang_db):
            with self.assertRaises(ValueError), yushang_sup.yushang_admission(self.yushang_db):
                self.fail('second database writer admitted')


if __name__ == '__main__':
    unittest.main()

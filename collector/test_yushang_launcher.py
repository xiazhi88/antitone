"""Independent installer regressions, with no real data, keys, or external feed requests."""
from contextlib import closing, contextmanager
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest

from yushang_collector import yushang_init_db
from yushang_china import YUSHANG_CHANNELS
from yushang_supervisor import _YUSHANG_NAME, YUSHANG_DEFAULT_PORT


@unittest.skipUnless(os.name == 'posix', 'POSIX launcher subprocess tests')
class YushangLauncherTests(unittest.TestCase):
    def setUp(self):
        yushang_tmp = tempfile.TemporaryDirectory()
        self.addCleanup(yushang_tmp.cleanup)
        self.yushang_root = Path(yushang_tmp.name).resolve()
        self.yushang_home = self.yushang_root / '用户 数据'
        self.yushang_home.mkdir()
        self.yushang_data = (self.yushang_home / 'Library' / 'Application Support' / 'Antitone Collector'
                             if sys.platform == 'darwin' else self.yushang_home / 'antitone-collector')
        self.yushang_env = {'HOME': str(self.yushang_home), 'XDG_DATA_HOME': str(self.yushang_home),
                            'PATH': str(Path(sys.executable).parent), 'TMPDIR': str(self.yushang_root)}
        self.yushang_package = self.yushang_root / '安装 新版'
        self.yushang_package.mkdir()
        for yushang_file in Path(__file__).resolve().parent.iterdir():
            if _YUSHANG_NAME.fullmatch(yushang_file.name) or yushang_file.name in {'start.sh', 'start.bat', 'README.md'}:
                shutil.copyfile(yushang_file, self.yushang_package / yushang_file.name)
        (self.yushang_package / 'yushang_release_key.txt').write_text('\n', encoding='ascii')
        # Guard the isolated bundle itself; failed setup must not accidentally fetch a real feed.
        yushang_module = self.yushang_package / 'yushang_collector.py'
        yushang_code = yushang_module.read_text(encoding='utf-8')
        yushang_probe = '    if yushang_source.yushang_file is not None:\n'
        yushang_guard = ('    if yushang_source.yushang_file is None:\n'
                         '        return b"<rss><channel></channel></rss>", yushang_source.yushang_url\n')
        self.assertIn(yushang_probe, yushang_code)
        yushang_code = yushang_code.replace(yushang_probe, yushang_guard + yushang_probe, 1)
        yushang_direct = '        yushang_items = yushang_collect_channel(yushang_source.channel_id)'
        self.assertEqual(yushang_code.count(yushang_direct),1)
        yushang_module.write_text(yushang_code.replace(yushang_direct, '        yushang_items = []'), encoding='utf-8')

    def _yushang_command(self, *yushang_args):
        return ['/bin/sh', str(self.yushang_package / 'start.sh'), *map(str, yushang_args)]

    def _yushang_run(self, *yushang_args, yushang_env=None):
        return subprocess.run(self._yushang_command(*yushang_args), cwd=self.yushang_root,
                              env=self.yushang_env if yushang_env is None else yushang_env,
                              text=True, encoding='utf-8', capture_output=True, timeout=12)

    @contextmanager
    def _yushang_service(self, *yushang_args):
        with tempfile.TemporaryFile(mode='w+b') as yushang_log:
            with subprocess.Popen(self._yushang_command(*yushang_args), cwd=self.yushang_root, env=self.yushang_env,
                                  stdout=yushang_log, stderr=subprocess.STDOUT) as yushang_proc:
                try:
                    yushang_end = time.monotonic() + 8
                    while time.monotonic() < yushang_end:
                        # pread avoids disturbing the child's offset into its own log.
                        yushang_output = os.pread(yushang_log.fileno(), 65536, 0).decode('utf-8', errors='replace')
                        yushang_match = re.search(r'listening on http://127\.0\.0\.1:(\d+)', yushang_output)
                        if yushang_match:
                            break
                        if yushang_proc.poll() is not None:
                            self.fail(yushang_output)
                        time.sleep(0.03)
                    else:
                        self.fail(yushang_output)
                    yield int(yushang_match[1])
                finally:
                    if yushang_proc.poll() is None:
                        yushang_proc.terminate()
                        try:
                            yushang_proc.wait(timeout=8)
                        except subprocess.TimeoutExpired:
                            yushang_proc.kill()
                            yushang_proc.wait()
                            raise
                    self.assertEqual(yushang_proc.returncode, 0,
                                     os.pread(yushang_log.fileno(), 65536, 0).decode('utf-8', errors='replace'))

    def _yushang_request(self, yushang_port, yushang_path, yushang_body=None, yushang_token=None, yushang_status=200):
        yushang_headers = ({'Content-Type': 'application/json', 'Origin': f'http://127.0.0.1:{yushang_port}',
                            'X-Antitone-CSRF': yushang_token} if yushang_body else {})
        with closing(HTTPConnection('127.0.0.1', yushang_port, timeout=4)) as yushang_conn:
            yushang_conn.request('POST' if yushang_body else 'GET', yushang_path,
                                 json.dumps(yushang_body) if yushang_body else None, yushang_headers)
            with yushang_conn.getresponse() as yushang_reply:
                yushang_bytes = yushang_reply.read()
                self.assertEqual(yushang_reply.status, yushang_status, yushang_bytes)
                return json.loads(yushang_bytes)

    def test_yushang_default_install_and_restart_after_moving_code(self):
        with socket.socket() as yushang_sock:
            try:
                yushang_sock.bind(('127.0.0.1', YUSHANG_DEFAULT_PORT))
            except OSError:
                self.skipTest('default test port is already in use')
        yushang_pack_config = self.yushang_package / 'default-feeds.json'
        yushang_default_input = yushang_pack_config.read_bytes()
        yushang_names = {yushang_row['name'] for yushang_row in json.loads(yushang_default_input)['sources']}
        self.assertEqual(len(yushang_names), 6)
        yushang_names.update(yushang_item['name'] for yushang_item in YUSHANG_CHANNELS.values())
        self.assertEqual(len(yushang_names), 12)
        with self._yushang_service() as yushang_port:
            self.assertEqual(yushang_port, 8101)
            self.assertEqual(set(self._yushang_request(yushang_port, '/healthz')['sources']), yushang_names)
            self._yushang_request(yushang_port, '/v1/news', yushang_status=401)
            self.assertEqual(self._yushang_request(yushang_port, '/admin/api/updates')['mode'], 'standalone')
            yushang_state = self._yushang_request(yushang_port, '/admin/api/state')
            self.assertFalse(yushang_state['paused'])
            self.assertEqual(len(yushang_state['sources']),12)
            self.assertTrue(all(yushang_row['enabled'] and yushang_row['builtin'] and yushang_row['customer_shared'] for yushang_row in yushang_state['sources']))
            yushang_source = next(yushang_row for yushang_row in yushang_state['sources'] if yushang_row['kind']=='rss')
            self._yushang_request(yushang_port, '/admin/api/action',
                                  {'action': 'source.remove', 'id': yushang_source['id'], 'revision': yushang_state['revision']},
                                  yushang_state['csrf'])
            yushang_names.remove(yushang_source['name'])
        yushang_saved = self.yushang_data / 'feeds.json'
        self.assertEqual(json.loads(yushang_saved.read_bytes()), json.loads(yushang_default_input))
        self.assertTrue((self.yushang_data / 'news.sqlite3').is_file())
        yushang_frozen = next((self.yushang_data / 'releases' / 'versions').iterdir()) / 'code'
        self.assertTrue((yushang_frozen / 'yushang_collector.py').is_file())
        self.assertTrue(all(not (yushang_frozen / yushang_name).exists() for yushang_name in ('start.sh', 'start.bat', 'README.md')))
        yushang_pack_config.write_text('{"sources":[]}', encoding='utf-8')
        self.yushang_package = self.yushang_package.rename(self.yushang_root / '换包 位置')
        with self._yushang_service('--port', 0, '--local-only', '--start-paused') as yushang_port:
            self.assertEqual(set(self._yushang_request(yushang_port, '/healthz')['sources']), yushang_names)
        self.assertEqual(json.loads(yushang_saved.read_bytes()), json.loads(yushang_default_input))

    def test_yushang_explicit_database_config_and_port_passthrough(self):
        yushang_db = self.yushang_root / '数据库 档案.sqlite3'
        yushang_config = self.yushang_root / '来源 配置.json'
        yushang_input = '{"sources":[{"name":"本地回放","file":"回放 文件.xml"}]}'.encode()
        yushang_config.write_bytes(yushang_input)
        with self._yushang_service('--db', yushang_db.name, '--config', yushang_config.name,
                                  '--port', 0, '--local-only', '--start-paused') as yushang_port:
            self.assertEqual(set(self._yushang_request(yushang_port, '/healthz')['sources']), {'本地回放'})
        self.assertTrue(yushang_db.is_file())
        self.assertFalse(self.yushang_data.exists())
        self.assertEqual(yushang_config.read_bytes(), yushang_input)
        self.assertEqual(self._yushang_run('--list-channels').returncode, 0)
        self.assertFalse(self.yushang_data.exists())
        (self.yushang_root / '回放 文件.xml').write_text(
            '<rss><channel><item><title>Fixture</title><link>https://example.invalid/fixture</link>'
            '<pubDate>Fri, 11 Dec 2026 04:00:00 GMT</pubDate></item></channel></rss>', encoding='utf-8')
        yushang_once = self._yushang_run('--once', '--db', yushang_db.name, '--config', yushang_config.name)
        self.assertEqual(yushang_once.returncode, 0, yushang_once.stderr)
        self.assertEqual(json.loads(yushang_once.stdout)['本地回放']['inserted'], 1)

    def test_yushang_existing_explicit_supervisor_command_still_reuses_its_versions(self):
        yushang_db = self.yushang_root / '原独立库.sqlite3'
        yushang_config = self.yushang_root / '原配置.json'
        yushang_versions = self.yushang_root / '原版本目录'
        yushang_config.write_text('{"sources":[]}', encoding='utf-8')
        yushang_init_db(yushang_db)
        with socket.socket() as yushang_sock:
            yushang_sock.bind(('127.0.0.1', 0))
            yushang_fixed_port = yushang_sock.getsockname()[1]
        yushang_args = ('--versions-dir', yushang_versions, '--config', yushang_config, '--db', yushang_db,
                        '--port', yushang_fixed_port, '--start-paused')
        for _ in range(2):
            with self._yushang_service(*yushang_args) as yushang_port:
                self.assertEqual(yushang_port, yushang_fixed_port)
                self.assertEqual(self._yushang_request(yushang_port, '/healthz')['sources'], {})
        self.assertEqual(len(list((yushang_versions / 'versions').iterdir())), 1)
        self.assertFalse(self.yushang_data.exists())

    def test_yushang_explicit_empty_configuration_controls_a_new_default_database(self):
        yushang_inputs = self.yushang_root / '空配置.json'
        yushang_inputs.write_text('{"sources": []}', encoding='utf-8')
        with self._yushang_service('--config', yushang_inputs, '--port', 0, '--start-paused') as yushang_port:
            self.assertEqual(self._yushang_request(yushang_port, '/healthz')['sources'], {})
            yushang_state = self._yushang_request(yushang_port, '/admin/api/state')
            self._yushang_request(yushang_port, '/admin/api/action',
                                  {'action': 'source.save', 'name': '旧订阅', 'url': 'https://example.org/feed.xml',
                                   'enabled': False, 'revision': yushang_state['revision']}, yushang_state['csrf'])
        yushang_db = self.yushang_data / 'news.sqlite3'
        yushang_admin = self.yushang_data / '.news.sqlite3-admin' / '.yushang-manager' / 'instance.json'
        yushang_before = yushang_db.read_bytes(), yushang_admin.read_bytes()
        yushang_inputs.write_text('{"sources":[{"name":"改动订阅","url":"https://example.invalid/changed"}]}', encoding='utf-8')
        yushang_result = self._yushang_run('--config', yushang_inputs, '--port', 0, '--start-paused')
        self.assertNotEqual(yushang_result.returncode, 0)
        self.assertIn('启动配置与后台保存的来源不匹配', yushang_result.stderr)
        self.assertEqual((yushang_db.read_bytes(), yushang_admin.read_bytes()), yushang_before)

    def test_yushang_existing_default_and_explicit_databases_do_not_get_seeded(self):
        yushang_db = self.yushang_data / 'news.sqlite3'
        yushang_init_db(yushang_db)
        with self._yushang_service('--port', 0, '--start-paused') as yushang_port:
            self.assertEqual(self._yushang_request(yushang_port, '/healthz')['sources'], {})
        yushang_explicit = self.yushang_root / '自选库.sqlite3'
        yushang_init_db(yushang_explicit)
        with self._yushang_service('--db', yushang_explicit, '--port', 0, '--start-paused') as yushang_port:
            self.assertEqual(self._yushang_request(yushang_port, '/healthz')['sources'], {})

    def test_yushang_legacy_default_requires_explicit_selection(self):
        yushang_old = self.yushang_package / '.yushang-data' / 'news.sqlite3'
        yushang_init_db(yushang_old)
        yushang_before = yushang_old.read_bytes()
        yushang_result = self._yushang_run('--port', 0, '--start-paused')
        self.assertNotEqual(yushang_result.returncode, 0, yushang_result.stdout)
        self.assertIn('旧版默认数据库', yushang_result.stderr)
        self.assertEqual(yushang_old.read_bytes(), yushang_before)
        self.assertFalse(self.yushang_data.exists())
        with self._yushang_service('--db', yushang_old, '--port', 0, '--start-paused') as yushang_port:
            self.assertEqual(self._yushang_request(yushang_port, '/healthz')['sources'], {})

    def test_yushang_missing_runtime_and_port_conflict_leave_database_untouched(self):
        yushang_result = self._yushang_run(yushang_env={**self.yushang_env, 'PATH': '/does-not-exist'})
        self.assertNotEqual(yushang_result.returncode, 0)
        self.assertIn('Python 3.10+', yushang_result.stderr)
        self.assertFalse(self.yushang_data.exists())
        yushang_db = self.yushang_root / '原库.sqlite3'
        with closing(sqlite3.connect(yushang_db)) as yushang_conn, yushang_conn:
            yushang_conn.execute('CREATE TABLE original(value)')
        yushang_before = yushang_db.read_bytes()
        with socket.socket() as yushang_sock:
            yushang_sock.bind(('127.0.0.1', 0))
            yushang_sock.listen()
            yushang_result = self._yushang_run('--db', yushang_db, '--port', yushang_sock.getsockname()[1], '--start-paused')
            self.assertNotEqual(yushang_result.returncode, 0)
            self.assertIn('已被占用', yushang_result.stderr)
        self.assertEqual(yushang_db.read_bytes(), yushang_before)
        yushang_result = self._yushang_run('--db', yushang_db, '--port', 0, '--start-paused')
        self.assertNotEqual(yushang_result.returncode, 0)
        self.assertIn('database belongs to another application', yushang_result.stderr)
        self.assertEqual(yushang_db.read_bytes(), yushang_before)

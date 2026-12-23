"""Exercise a real unzipped standalone release without contacting any feed or using a real user profile."""
from pathlib import Path
from urllib.request import build_opener, ProxyHandler, Request
from urllib.error import HTTPError
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def verify(bundle):
    assert sys.flags.optimize == 0 and os.name == 'posix'
    resources = json.loads((ROOT / 'src-tauri/tauri.conf.json').read_text(encoding='utf-8'))['bundle'].get('resources')
    assert resources == {'../LICENSE.md':'legal/LICENSE.md',
                         '../THIRD_PARTY_NOTICES.md':'legal/THIRD_PARTY_NOTICES.md',
                         '../src/fonts/OFL.txt':'legal/src/fonts/OFL.txt'}, 'Only legal notices may be added to the desktop'
    for yushang_path in resources:
        yushang_file = ROOT/'src-tauri'/yushang_path
        assert yushang_file.is_file() and not yushang_file.is_symlink() and yushang_file.resolve().is_relative_to(ROOT)
    yushang_legal = {'LICENSE.md', 'THIRD_PARTY_NOTICES.md'}
    expected = set(json.loads((ROOT / 'scripts/collector-files.json').read_text(encoding='utf-8')))
    expected.update(('start.sh', 'start.bat'))
    expected.update(yushang_legal)
    with tempfile.TemporaryDirectory(prefix='independent-') as folder:
        work = Path(folder).resolve()
        home, code = work / '数据 home', work / 'Antitone 采集端'
        home.mkdir(mode=0o700)
        code.mkdir(mode=0o700)
        with zipfile.ZipFile(bundle) as archive:
            assert len(archive.namelist()) == len(expected) and set(archive.namelist()) == expected
            for name in archive.namelist():
                yushang_source = ROOT / name if name in yushang_legal else ROOT / 'collector' / name
                assert Path(name).name == name and archive.read(name) == yushang_source.read_bytes()
            archive.extractall(code)
        env = {'PATH': str(Path(sys.executable).parent) + ':/usr/bin:/bin', 'HOME': str(home),
               'XDG_DATA_HOME': str(home / 'data'), 'TMPDIR': str(work)}
        db = (home / 'Library/Application Support/Antitone Collector' if sys.platform == 'darwin'
              else home / 'data/antitone-collector') / 'news.sqlite3'
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        base = 'http://127.0.0.1:' + str(port)
        opener = build_opener(ProxyHandler({}))

        def call(path, data=None, csrf=None, key=None):
            headers = {}
            if csrf:
                headers.update({'Origin':base, 'X-Antitone-CSRF':csrf, 'Content-Type':'application/json'})
            if key:
                headers['X-API-Key'] = key
            with opener.open(Request(base+path, headers=headers, data=json.dumps(data).encode() if data else None),timeout=3) as reply:
                return json.load(reply)

        for round_no in (1, 2):
            log = work / ('start-%s.log' % round_no)
            with log.open('wb') as output:
                proc = subprocess.Popen(['/bin/sh', str(code / 'start.sh'), '--local-only', '--start-paused', '--port', str(port)],
                                        stdin=subprocess.DEVNULL, stdout=output, stderr=output, cwd=work, env=env)
            try:
                for attempt in range(160):
                    if proc.poll() is not None:
                        raise RuntimeError('launch failed: '+log.read_text(errors='replace')[-280:])
                    try:
                        state = call('/admin/api/state')
                        break
                    except OSError:
                        time.sleep(.1)
                else:
                    raise RuntimeError('no response from standalone service')
                assert state['mode']=='standalone' and state['paused'] and db.is_file()
                yushang_state = call('/admin/api/updates')
                assert yushang_state['mode']=='standalone'
                assert yushang_state['current']==json.loads((ROOT/'package.json').read_text('utf-8'))['version']
                if not (code/'yushang_release_key.txt').read_text('ascii').strip():
                    assert not yushang_state['configured'] and yushang_state['status']=='unconfigured'
                for yushang_body in (None, {'action':'state'}):
                    try:
                        call('/admin/api/subscription',yushang_body,state['csrf'])
                    except HTTPError as yushang_error:
                        assert yushang_error.code == 404
                    else:
                        raise AssertionError('Unexpected service on this build')
                assert not any(yushang_name.startswith(('yushang_purchase','yushang_subscription','yushang_sources_')) for yushang_name in expected)
                assert call('/admin/api/merchant')['enabled'] is False
                rows = [s for s in state['sources'] if s['enabled']]
                assert len(rows) == (12 if round_no == 1 else 11)
                assert sum(row['kind']=='rss' for row in rows)==(6 if round_no==1 else 5)
                assert sum(row['kind']=='channel' for row in rows)==6
                assert all(row['builtin'] and row['customer_shared']==row['enabled'] for row in state['sources'])
                assert not any(s['busy'] for s in state['sources']) and not state['logs']
                try:
                    call('/v1/news')
                except HTTPError as error:
                    assert error.code == 401
                else:
                    raise AssertionError('Unauthenticated data request accepted')
                if round_no == 1:
                    key = call('/admin/api/keys',{'action':'create','name':'test-only'},state['csrf'])['api_key']
                    call('/admin/api/action', {'action':'source.save','id':rows[0]['id'],'revision':state['revision'],
                                             'enabled':False},state['csrf'])
                assert call('/v1/news',key=key)['items'] == []
                assert not list(code.rglob('*.sqlite*'))
                print('PASS unpacked standalone run',round_no,'sources',len(rows),'auth, no fetch, no desktop, no local DB in bundle')
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=25)
            assert proc.returncode == 0


if __name__ == '__main__':
    verify(Path(sys.argv[1]).resolve())

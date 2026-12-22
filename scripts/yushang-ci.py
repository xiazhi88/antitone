"""Build a deterministic collector; stage only independently signed release bytes."""
from pathlib import Path
import hashlib
import json
import os
import re
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'collector'))
import yushang_updates as updates


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def validate_archive(path, standalone=False):
    expected = set(json.loads((ROOT / 'scripts/collector-files.json').read_text(encoding='utf-8')))
    launchers = {'start.sh', 'start.bat'} if standalone else set()
    yushang_legal = {'LICENSE.md', 'THIRD_PARTY_NOTICES.md'} if standalone else set()
    expected.update(launchers | yushang_legal)
    with zipfile.ZipFile(path) as bundle:
        require(len(bundle.infolist()) == len(expected) and set(bundle.namelist()) == expected, 'Collector file list differs')
        for name in sorted(expected):
            file = ROOT / name if name in yushang_legal else ROOT / 'collector' / name
            require(file.is_file() and not file.is_symlink() and
                    (name in launchers or name in yushang_legal or name == 'default-feeds.json' or re.fullmatch(r'yushang_[a-z0-9_]+\.(py|css|html|js|json|txt)', name)), 'Invalid resource path')
            require(bundle.getinfo(name).file_size == file.stat().st_size and bundle.read(name) == file.read_bytes(), 'Collector bytes differ')
    print('Verified collector resources:', len(expected))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def archive(output, standalone=False):
    output.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/yushang-release.py'), 'archive', str(output), *(['--standalone'] if standalone else [])], check=True)
    validate_archive(output, standalone)
    with output.with_suffix('.zip.sha256').open('x', encoding='ascii') as fp:
        fp.write(f'{digest(output.read_bytes())}  {output.name}\n')


def release(tag):
    require(bool(re.fullmatch(r'v(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}', tag)), 'Invalid release tag')
    def commit(ref):
        return subprocess.check_output(['git', 'rev-parse', '--verify', ref + '^{commit}'], text=True).strip()
    require(commit('refs/tags/' + tag) == commit('HEAD') == os.environ.get('GITHUB_SHA'), 'Tag does not pin this workflow revision')
    require(updates._public_key(), 'No release trust root; no draft permitted')
    # Immutable signed staging URL, never the live stable feed.
    prefix = 'https://antione.cc/updates/' + tag + '/'
    raw = updates._fetch(prefix + 'release.json', 64000)
    doc = updates.yushang_verify(json.loads(raw.decode('utf-8'), object_pairs_hook=updates._unique))
    desktop, collector = doc['desktop'], doc['collector']
    require(doc['release'] == tag[1:] and updates._matches(doc), 'Version/API mismatch')
    for name in ('package.json', 'src-tauri/tauri.conf.json'):
        require(json.loads((ROOT / name).read_text(encoding='utf-8'))['version'] == desktop['version'], 'Desktop version mismatch')
    require('package' in collector and set(desktop['packages']) == set(updates._YUSHANG_OS), 'Full two-platform batch required')
    out = ROOT / 'dist'
    out.mkdir(mode=0o700)
    (out / 'release.json').write_bytes(raw)
    digests = [digest(raw) + '  release.json']
    for name, item, magic in [('collector.zip', collector['package'], b'PK\x03\x04'),
                              ('Antitone-arm64.pkg', desktop['packages']['darwin-aarch64'], b'xar!'),
                              ('Antitone-x64.msi', desktop['packages']['windows-x86_64'], bytes.fromhex('d0cf11e0a1b11ae1'))]:
        require(item['url'] == prefix + name, 'Unexpected artifact URL')
        data = updates._fetch(item['url'], item['bytes'])
        require(data.startswith(magic) and len(data) == item['bytes'] and digest(data) == item['sha256'], 'Artifact check failed')
        (out / name).write_bytes(data)
        if name == 'collector.zip':
            validate_archive(out / name)
        digests.append(item['sha256'] + '  ' + name)
    archive(out / 'Antitone-collector.zip', True)
    digests.append(digest((out / 'Antitone-collector.zip').read_bytes()) + '  Antitone-collector.zip')
    (out / 'SHA256SUMS').write_text('\n'.join(digests) + '\n', encoding='ascii')
    with (ROOT / 'release-notes.txt').open('x', encoding='utf-8') as notes:
        notes.write(desktop['notes'])


if __name__ == '__main__':
    os.chdir(ROOT)
    if len(sys.argv) == 3 and sys.argv[1] == 'archive':
        archive(Path(sys.argv[2]))
    elif len(sys.argv) == 3 and sys.argv[1] == 'standalone':
        archive(Path(sys.argv[2]), True)
    elif len(sys.argv) == 3 and sys.argv[1] == 'release':
        release(sys.argv[2])
    else:
        raise SystemExit('Usage: yushang-ci.py archive OUTPUT.zip | standalone OUTPUT.zip | release vX.Y.Z')

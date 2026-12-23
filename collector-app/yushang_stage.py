"""Assemble a local, non-public collector application payload without pip or a host Python installation."""
from __future__ import annotations
from pathlib import Path
import sys
import hashlib
import json
import re
import stat
import tarfile
import zipfile

YUSHANG_DIR = Path(__file__).resolve().parent
YUSHANG_TOP = YUSHANG_DIR.parent
YUSHANG_INPUTS = {
    'mac': ('cpython-3.14.11+20261215-aarch64-apple-darwin-install_only_stripped.tar.gz',
            '31560ea435133f1f81691492e56a84471e618ce242a835eb87e24c79c57c993c',
            'https://github.com/astral-sh/python-build-standalone/releases/tag/20261215'),
    'windows': ('python-3.14.11-embed-amd64.zip',
                '52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964',
                'https://www.python.org/downloads/release/python-31411/')
}


def yushang_put(yushang_base, yushang_name, yushang_bytes, yushang_exe=False):
    if not re.fullmatch(r'[A-Za-z0-9_.+/-]+', yushang_name) or '..' in yushang_name or yushang_name.startswith('/'):
        raise ValueError('unexpected filename')
    yushang_target = yushang_base/yushang_name
    yushang_target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    with yushang_target.open('xb') as yushang_stream:
        yushang_stream.write(yushang_bytes)
    yushang_target.chmod(0o755 if yushang_exe else 0o644)


def yushang_mac(yushang_archive, yushang_dest):
    with tarfile.open(yushang_archive, 'r:gz') as yushang_tar:
        for yushang_item in yushang_tar:
            if not yushang_item.isfile() or not yushang_item.name.startswith('python/'):
                continue
            yushang_name = yushang_item.name.removeprefix('python/')
            if yushang_name == 'bin/python3.14':
                yushang_name = 'bin/python3'
            elif yushang_name.startswith('lib/python3.14/'):
                if set(Path(yushang_name).parts) & {'__pycache__','site-packages','tkinter','idlelib','turtledemo','ensurepip','test','config-3.14-darwin'}:
                    continue
                if yushang_name.endswith('.so') and Path(yushang_name).name.startswith(('_tkinter.', '_test', '_ctypes_test.', '_codecs_hk.')):
                    continue
                if yushang_name.endswith('/big5hkscs.py') or not yushang_name.endswith(('.py','.so','LICENSE.txt')):
                    continue
            elif yushang_name != 'lib/libpython3.14.dylib':
                continue
            yushang_put(yushang_dest, yushang_name, yushang_tar.extractfile(yushang_item).read(), yushang_name=='bin/python3')
    for yushang_path in ('bin/python3','lib/libpython3.14.dylib','lib/python3.14/LICENSE.txt','lib/python3.14/encodings/__init__.py'):
        if not (yushang_dest/yushang_path).is_file():
            raise ValueError(yushang_path)


def yushang_windows(yushang_archive, yushang_dest):
    with zipfile.ZipFile(yushang_archive) as yushang_zip:
        for yushang_item in yushang_zip.infolist():
            yushang_name = yushang_item.filename
            if (not re.fullmatch(r'[A-Za-z0-9_.-]+\.(exe|dll|pyd|zip|_pth|txt|cat)', yushang_name)
                    or stat.S_ISLNK(yushang_item.external_attr >> 16)):
                raise ValueError(yushang_name)
            if yushang_name in ('_remote_debugging.pyd', 'pythonw.exe'):
                continue
            yushang_put(yushang_dest, yushang_name, yushang_zip.read(yushang_item))
    if (yushang_dest/'python314._pth').read_text('ascii').splitlines()[:2] != ['python314.zip','.']:
        raise ValueError('unexpected runtime path policy')


def yushang_stage(yushang_kind, yushang_source, yushang_destination):
    yushang_file, yushang_pin, yushang_origin = YUSHANG_INPUTS[yushang_kind]
    yushang_archive = yushang_source/yushang_file
    if not yushang_archive.is_file() or yushang_archive.is_symlink() or hashlib.sha256(yushang_archive.read_bytes()).hexdigest() != yushang_pin:
        raise ValueError('runtime source mismatch')
    yushang_destination.mkdir(parents=True, exist_ok=False)
    (yushang_mac if yushang_kind=='mac' else yushang_windows)(yushang_archive, yushang_destination/'runtime')
    if yushang_kind == 'windows':
        # Windows does not ship the IANA file used for US market timestamps.
        yushang_wheel = yushang_source/'tzdata-2026.6-py2.py3-none-any.whl'
        if hashlib.sha256(yushang_wheel.read_bytes()).hexdigest() != '0a10eec6e13ef16b627fabed9a5f2ba61a62b1c67f327305f4e7e412a70b4aec':
            raise ValueError('timezone archive mismatch')
        with zipfile.ZipFile(yushang_wheel) as yushang_tz:
            yushang_put(yushang_destination,'zones/America/New_York',yushang_tz.read('tzdata/zoneinfo/America/New_York'))
            for yushang_notice in ('LICENSE','licenses/LICENSE_APACHE'):
                yushang_put(yushang_destination,'legal/tzdata/'+Path(yushang_notice).name,
                            yushang_tz.read('tzdata-2026.6.dist-info/licenses/'+yushang_notice))
    yushang_names = json.loads((YUSHANG_TOP/'scripts/collector-files.json').read_text('utf-8'))
    for yushang_name in yushang_names:
        if not re.fullmatch(r'yushang_[a-z0-9_]+\.(?:py|html|js|css|json|txt)|default-feeds\.json', yushang_name):
            raise ValueError('unexpected collector file')
        yushang_put(yushang_destination, 'collector/'+yushang_name, (YUSHANG_TOP/'collector'/yushang_name).read_bytes())
    yushang_put(yushang_destination, 'host/yushang_host.py', (YUSHANG_DIR/'shared/yushang_host.py').read_bytes())
    for yushang_name in ('LICENSE.md','THIRD_PARTY_NOTICES.md','src/fonts/OFL.txt'):
        yushang_put(yushang_destination, 'legal/'+yushang_name, (YUSHANG_TOP/yushang_name).read_bytes())
    yushang_notice = ('Antitone Collector 1.0.0 — 仅内部测试，不对外分发。\n'
        f'Embedded runtime: {yushang_file}\nSHA-256: {yushang_pin}\nSource: {yushang_origin}\n'
        'The bundled CPython license is in runtime. Archive contents were selected for this application.\n'
        'Third-party copyright, corresponding sources and redistribution review are pending.\n')
    yushang_put(yushang_destination, 'legal/RUNTIME.txt', yushang_notice.encode())
    for yushang_child in yushang_destination.rglob('*'):
        if yushang_child.is_dir():
            yushang_child.chmod(0o755)
    yushang_destination.chmod(0o755)
    print('local payload', yushang_kind, len(yushang_names), yushang_pin)


if __name__ == '__main__':
    yushang_stage(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))

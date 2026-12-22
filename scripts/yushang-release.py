"""Prepare release bytes, or validate an external detached signature. Never holds signing keys or publishes."""
from pathlib import Path
import argparse
import re
import hashlib
import json
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'collector'))
import yushang_updates as updates


def artifact(path, url):
    if not path.is_file() or path.is_symlink():
        raise ValueError('需要真实的常规安装文件')
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda:stream.read(1024*1024), b''):
            digest.update(chunk)
    return dict(url=url, bytes=path.stat().st_size, sha256=digest.hexdigest())


def yushang_files(standalone=False):
    # The signed updater accepts code only. Downloadable installations also need launchers.
    names = json.loads((ROOT / 'scripts/collector-files.json').read_text(encoding='utf-8'))
    if (not isinstance(names, list) or not names or len(set(names)) != len(names) or
        not all(re.fullmatch(r'yushang_[a-z0-9_]+\.(?:py|html|js|css|json|txt)|default-feeds\.json', name) for name in names)):
        raise ValueError('invalid collector file manifest')
    if standalone:
        names += ['start.sh', 'start.bat', 'LICENSE.md', 'THIRD_PARTY_NOTICES.md']
    return sorted(names)


def archive(path, standalone=False):
    with zipfile.ZipFile(path, 'x', compression=zipfile.ZIP_DEFLATED) as out:
        for name in yushang_files(standalone):
            actual = ROOT / name if standalone and name in ('LICENSE.md', 'THIRD_PARTY_NOTICES.md') else ROOT / 'collector' / name
            if not actual.is_file() or actual.is_symlink():
                raise ValueError('打包资源缺失或是链接：'+name)
            entry = zipfile.ZipInfo(name, (2026,1,1,0,0,0))
            entry.create_system = 3
            entry.external_attr = (0o100700 if name == 'start.sh' else 0o100600) << 16
            out.writestr(entry,actual.read_bytes(),compress_type=zipfile.ZIP_DEFLATED)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    sub = cli.add_subparsers(dest='action',required=True)
    pack = sub.add_parser('archive'); pack.add_argument('output', type=Path)
    pack.add_argument('--standalone', action='store_true', help='include end-user launch scripts; not an in-place update')
    prep = sub.add_parser('prepare')
    for name in ('release','desktop','min-collector','notes','output'):
        prep.add_argument('--'+name,required=True)
    prep.add_argument('--collector-zip',nargs=2,metavar=('PATH','PUBLIC_URL'))
    prep.add_argument('--installer',nargs=3,metavar=('PLATFORM','PATH','PUBLIC_URL'),action='append',required=True)
    verify = sub.add_parser('seal')
    verify.add_argument('payload',type=Path); verify.add_argument('signature',type=Path);verify.add_argument('output',type=Path)
    args = cli.parse_args()
    if args.action == 'archive':
        archive(args.output, args.standalone)
        print('已创建未发布的采集端归档。');return
    if not updates._public_key():
        raise ValueError('发布公钥尚未固定，禁止生成正式发布清单')
    if args.action == 'prepare':
        packages = {}
        for platform, file, url in args.installer:
            if platform in packages or platform not in updates._YUSHANG_OS or not file.endswith(updates._YUSHANG_OS[platform]):
                raise ValueError('平台重复或安装包类型不匹配')
            if not Path(url).name or not Path(url).name[0].isalnum():raise ValueError('安装包名称需以字母或数字开头')
            packages[platform]=artifact(Path(file),url)
        collector = dict(version=updates.YUSHANG_VERSION,api=updates.YUSHANG_API)
        if args.collector_zip:
            file,url = args.collector_zip
            with zipfile.ZipFile(file) as inp:
                expected = set(yushang_files())
                if len(inp.infolist()) != len(expected) or set(inp.namelist()) != expected:
                    raise ValueError('采集归档的资源清单不一致')
                for name in expected:
                    source=ROOT/'collector'/name
                    if source.is_symlink() or inp.getinfo(name).file_size != source.stat().st_size or inp.read(name) != source.read_bytes():
                        raise ValueError('采集归档与冻结代码或信任公钥不匹配')
            collector['package']=artifact(Path(file),url)
        doc=dict(schema='antitone.release/v1',release=args.release,collector=collector,
                 desktop=dict(version=args.desktop,min_collector=args.min_collector,api=updates.YUSHANG_API,
                              notes=Path(args.notes).read_text(encoding='utf-8').strip(),packages=packages))
        raw=json.dumps(updates.yushang_validate_document(doc),ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()
        if len(raw)>24576:raise ValueError('版本清单过长')
        with Path(args.output).open('xb') as out:out.write(raw)
        print('请在独立签名环境中对该文件的原始字节签名，勿加入换行。');return
    envelope=dict(payload=args.payload.read_bytes().decode('utf-8'),signature=args.signature.read_bytes().hex())
    updates.yushang_verify(envelope)
    data=json.dumps(envelope,ensure_ascii=False,separators=(',',':')).encode()
    if len(data)>updates._YUSHANG_MAX:raise ValueError('签名清单过长')
    with args.output.open('xb') as out:out.write(data)
    print('签名清单校验通过，未上传。')


if __name__ == '__main__':
    try:main()
    except (ValueError,OSError,KeyError,zipfile.BadZipFile) as exc:sys.exit(str(exc))

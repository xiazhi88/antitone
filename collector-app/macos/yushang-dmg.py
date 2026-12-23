"""Package a pre-built, ad hoc signed Collector app. Never touches /Applications."""
from pathlib import Path
import datetime, hashlib, json, os, plistlib, shutil, subprocess, sys

YUSHANG_TOP = Path(__file__).resolve().parents[2]
YUSHANG_NAME = 'Antitone Collector.app'
YUSHANG_VOLUME = 'Antitone Collector 1.0.0'


def yushang_hash(yushang_path):
    return hashlib.sha256(yushang_path.read_bytes()).hexdigest()


def yushang_tree(yushang_dir):
    yushang_paths = list(yushang_dir.rglob('*'))
    if any(yushang_p.is_symlink() for yushang_p in yushang_paths):
        raise ValueError('unexpected link in application')
    return {yushang_p.relative_to(yushang_dir).as_posix(): yushang_hash(yushang_p)
            for yushang_p in yushang_paths if yushang_p.is_file()}


def yushang_package(yushang_source, yushang_out):
    assert __debug__ and sys.platform=='darwin' and yushang_source.name==YUSHANG_NAME
    yushang_out.mkdir(parents=True,exist_ok=False)
    yushang_home=yushang_out/'test-home';yushang_home.mkdir()
    yushang_env={'HOME':str(yushang_home),'TMPDIR':str(yushang_home),'PATH':'/usr/bin:/bin:/sbin:/usr/sbin','LANG':'en_US.UTF-8'}
    def yushang_do(*yushang_args):
        return subprocess.check_output([str(yushang_arg) for yushang_arg in yushang_args],timeout=180,env=yushang_env)
    def yushang_disk(*yushang_args):
        return yushang_do('/usr/bin/hdiutil',*yushang_args)
    yushang_files=yushang_tree(yushang_source)
    def yushang_check(yushang_app, yushang_test=False):
        assert yushang_tree(yushang_app)==yushang_files
        yushang_main=yushang_app/'Contents/MacOS/AntitoneCollector'
        yushang_res=yushang_app/'Contents/Resources'
        yushang_info=plistlib.loads((yushang_app/'Contents/Info.plist').read_bytes())
        assert yushang_info['CFBundleIdentifier']=='cc.antione.collector' and yushang_info['CFBundleShortVersionString']=='1.0.0' and yushang_info['LSUIElement']
        assert yushang_do('/usr/bin/lipo','-archs',yushang_main).strip()==b'arm64'
        yushang_do('/usr/bin/codesign','--verify','--deep','--strict',yushang_app)
        for yushang_n in json.loads((YUSHANG_TOP/'scripts/collector-files.json').read_bytes()):
            assert yushang_hash(yushang_res/'collector'/yushang_n)==yushang_hash(YUSHANG_TOP/'collector'/yushang_n)
        assert yushang_hash(yushang_res/'host/yushang_host.py')==yushang_hash(YUSHANG_TOP/'collector-app/shared/yushang_host.py')
        assert yushang_hash(yushang_res/'legal/LICENSE.md')==yushang_hash(YUSHANG_TOP/'LICENSE.md')
        assert (yushang_res/'runtime/lib/python3.14/LICENSE.txt').stat().st_size>1000
        if yushang_test:
            assert yushang_do(yushang_main,'--verify-app').strip()==b'VERIFY_OK'
            assert yushang_files==yushang_tree(yushang_app)
    yushang_check(yushang_source)
    yushang_raw=yushang_out/'work.dmg';yushang_dest=yushang_out/'Antitone-Collector-1.0.0-macOS-arm64.dmg'
    yushang_disk('create','-size','160m','-fs','HFS+','-type','UDIF','-nospotlight','-volname',YUSHANG_VOLUME,yushang_raw)
    yushang_text=('Antitone Collector 1.0.0 · macOS 13+ · Apple Silicon · 内部验收\n\n'
        '请先退出旧版采集服务；已有数据请先备份。将 Antitone Collector 拖到 Applications，推出本磁盘后，从应用程序双击打开。无需自行安装 Python。\n'
        '菜单栏显示采集图标。管理后台只在本机打开：http://127.0.0.1:8101/admin 。创建访问密钥后，在 Antitone PULSE 中填写 http://127.0.0.1:8101 和密钥。\n'
        '默认仅本机访问；仅在你选择可信局域网后，才允许内网数据连接。HTTP 明文传输。安全退出会停止此应用自己的服务。\n\n'
        '本包为本机临时签名，未进行苹果公证。软件及内置运行环境的再分发许可尚待复核，请勿外发。\n')
    for yushang_readonly in (False,True):
        yushang_mount=yushang_out/('verify' if yushang_readonly else 'populate');yushang_mount.mkdir()
        yushang_tab=plistlib.loads(yushang_disk('attach','-plist','-readonly' if yushang_readonly else '-readwrite','-nobrowse','-noautoopen','-owners','off','-mountpoint',yushang_mount,yushang_dest if yushang_readonly else yushang_raw))
        assert os.path.ismount(yushang_mount) and sum(yushang_e.get('mount-point')==str(yushang_mount) for yushang_e in yushang_tab['system-entities'])==1
        try:
            if not yushang_readonly:
                yushang_do('/usr/bin/ditto','--norsrc','--noextattr',yushang_source,yushang_mount/YUSHANG_NAME)
                os.symlink('/Applications',yushang_mount/'Applications')
                with (yushang_mount/'安装说明.txt').open('x',encoding='utf-8') as yushang_writer:
                    yushang_writer.write(yushang_text)
                (yushang_mount/'安装说明.txt').chmod(0o644)
            else:
                assert os.statvfs(yushang_mount).f_flag & os.ST_RDONLY
            assert os.readlink(yushang_mount/'Applications')=='/Applications'
            assert {yushang_n.name for yushang_n in yushang_mount.iterdir() if not yushang_n.name.startswith('.')}=={YUSHANG_NAME,'Applications','安装说明.txt'}
            assert (yushang_mount/'安装说明.txt').read_text('utf-8')==yushang_text
            yushang_check(yushang_mount/YUSHANG_NAME,yushang_readonly)
        finally:
            yushang_disk('detach','-quiet',yushang_mount)
        assert not os.path.ismount(yushang_mount)
        if not yushang_readonly:
            yushang_disk('convert',yushang_raw,'-format','UDZO','-imagekey','zlib-level=9','-o',yushang_dest)
            yushang_disk('verify','-quiet',yushang_dest)
    yushang_doc=dict(verified=datetime.datetime.now().astimezone().isoformat(),name=yushang_dest.name,
                     sha256=yushang_hash(yushang_dest),bytes=yushang_dest.stat().st_size,files=len(yushang_files),
                     app='cc.antione.collector',version='1.0.0',arch='arm64',mounted_verify='VERIFY_OK',readOnly=True,
                     signature='ad hoc',notarized=False,installed=False)
    with (yushang_out/'receipt.json').open('x') as yushang_stream:json.dump(yushang_doc,yushang_stream,indent=2)
    print(yushang_doc)


if __name__=='__main__':
    if not __debug__:raise SystemExit('Run with assertions enabled')
    yushang_package(Path(sys.argv[1]).resolve(),Path(sys.argv[2]).resolve())

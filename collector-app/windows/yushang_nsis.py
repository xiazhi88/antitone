"""Generate per-file NSIS include lists for a dedicated new build directory."""
from pathlib import Path
import re
import sys


def yushang_includes(yushang_names, yushang_output):
    yushang_all = sorted(yushang_names)
    if len({yushang_name.casefold() for yushang_name in yushang_all}) != len(yushang_all):
        raise ValueError('ambiguous files')
    if not {'AntitoneCollector.exe', 'host/yushang_host.py', 'runtime/python.exe',
            'runtime/python314.zip', 'legal/LICENSE.md', 'collector/yushang_collector.py'} <= set(yushang_all):
        raise ValueError('incomplete runtime')
    yushang_install, yushang_remove, yushang_dirs = [], [], set()
    for yushang_name in yushang_all:
        if (not re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_./-]*', yushang_name) or '..' in yushang_name
                or ('/' not in yushang_name and yushang_name!='AntitoneCollector.exe')
                or re.search(r'(?i)\.(?:sqlite3?|log|bak|key|pfx|pem|pyc|cs)$', yushang_name)):
            raise ValueError('no local data or extra files')
        yushang_rel=yushang_name.replace('/',chr(92))
        yushang_parts=yushang_rel.split(chr(92))[:-1]
        for yushang_i in range(len(yushang_parts)):
            yushang_dirs.add(chr(92).join(yushang_parts[:yushang_i+1]))
        yushang_end=('\\'+chr(92).join(yushang_parts)) if yushang_parts else ''
        yushang_install.append('SetOutPath "$INSTDIR'+yushang_end+'"')
        yushang_leaf = yushang_rel.rsplit('\\', 1)[-1]
        yushang_install.append('File "/oname='+yushang_leaf+'" "app\\'+yushang_rel+'"')
        yushang_install.append('IfFileExists "$INSTDIR\\'+yushang_rel+'" +2 0')
        yushang_install.append('  Goto yushang_failed')
        if yushang_parts:
            yushang_remove.append('Delete "$INSTDIR\\'+yushang_rel+'"')
    for yushang_dir in sorted(yushang_dirs,key=lambda yushang_s:(-yushang_s.count(chr(92)),yushang_s)):
        yushang_remove.append('RMDir "$INSTDIR\\'+yushang_dir+'"')
    for yushang_target,yushang_lines in [('files.nsh',yushang_install),('remove.nsh',yushang_remove)]:
        with (yushang_output/yushang_target).open('x',encoding='ascii',newline='\r\n') as yushang_writer:
            yushang_writer.write('\n'.join(yushang_lines)+'\n')


if __name__=='__main__':
    yushang_base=Path(sys.argv[1]).resolve(strict=True)
    yushang_includes([yushang_p.relative_to(yushang_base/'app').as_posix() for yushang_p in (yushang_base/'app').rglob('*') if yushang_p.is_file()],yushang_base)

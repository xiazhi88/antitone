#!/bin/sh
# Launch the standalone service without depending on the caller's directory.
case $0 in
    */*) yushang_parent=${0%/*} ;;
    *) yushang_parent=. ;;
esac
yushang_dir=$(CDPATH='' cd -P -- "${yushang_parent:-/}" && pwd) || exit 1
if [ ! -f "$yushang_dir/yushang_supervisor.py" ]; then
    printf '%s\n' 'Antitone: 缺少 yushang_supervisor.py，请完整解压采集端安装包。' >&2
    exit 1
fi

for yushang_python in python3 python python3.15 python3.14 python3.13 python3.12 python3.11 python3.10; do
    if command -v "$yushang_python" >/dev/null 2>&1 &&
        "$yushang_python" -I -S -B -c 'import sys, sqlite3, ssl; sys.exit(not (sys.version_info.major == 3 and sys.version_info >= (3, 10)))' >/dev/null 2>&1; then
        exec "$yushang_python" -I -S -B -X utf8 "$yushang_dir/yushang_supervisor.py" "$@"
    fi
done
printf '%s\n' 'Antitone: 找不到带 SQLite 和 SSL 的 Python 3.10+。请安装兼容的 Python 3，并确认其在 PATH 中。' >&2
exit 1

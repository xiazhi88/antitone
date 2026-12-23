#!/bin/sh
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ "$#" -eq 2 ] || { echo 'usage: sh yushang-app.sh <verified runtime archives> <new absolute build directory>' >&2; exit 64; }
case "$2" in /*) ;; *) exit 64;; esac
umask 022
mkdir "$2"
app="$2/Antitone Collector.app"
main="$app/Contents/MacOS/AntitoneCollector"
r="$app/Contents/Resources"
mkdir -p "$app/Contents/MacOS"
cp "$here/Info.plist" "$app/Contents/Info.plist"
/usr/bin/plutil -lint "$app/Contents/Info.plist"
python3 -IBS "$here/../yushang_stage.py" mac "$1" "$r"
cp "$here/../../src-tauri/icons/icon.icns" "$r/Collector.icns"
sh "$here/yushang-build.sh" "$main"
# Sign copied runtime binaries inside-out, never the runtime archive or a user installation.
find "$r/runtime" -type f \( -name '*.so' -o -name '*.dylib' -o -name 'python3' \) -exec sh -ec 'for yushang_bin do /usr/bin/codesign --force --sign - --timestamp=none "$yushang_bin"; done' _ {} +
/usr/bin/codesign --force --sign - --timestamp=none "$app"
/usr/bin/codesign --verify --strict --deep "$app"
mkdir "$2/test-home"
env -i PATH=/usr/bin:/bin HOME="$2/test-home" TMPDIR="$2/test-home" "$main" --verify-app

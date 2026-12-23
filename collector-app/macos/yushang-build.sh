#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
    printf '%s\n' 'Usage: sh yushang-build.sh /absolute/path/to/output/AntitoneCollector' >&2
    exit 64
fi
yushang_output=$1
case "$yushang_output" in
    /*) ;;
    *) printf '%s\n' 'Output must be an absolute path.' >&2; exit 64 ;;
esac

yushang_here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
yushang_sdk=$(xcrun --sdk macosx --show-sdk-path)
mkdir -p -- "$(dirname -- "$yushang_output")"
xcrun --sdk macosx swiftc \
    -swift-version 5 -sdk "$yushang_sdk" -target arm64-apple-macosx13.0 \
    -warnings-as-errors -O -parse-as-library -module-name YushangCollector \
    -framework AppKit -framework Carbon -framework ServiceManagement \
    "$yushang_here/YushangChild.swift" "$yushang_here/YushangApplication.swift" \
    -o "$yushang_output"

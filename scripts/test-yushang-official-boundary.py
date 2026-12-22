"""Guard the three built-in service paths. This check makes no network requests."""
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

YUSHANG_ROOT = Path(__file__).resolve().parents[1]
YUSHANG_SITE = 'antione.cc'
YUSHANG_TARGETS = {
    'collector/yushang_updates.py': '/updates/stable.json',
    'src-tauri/src/yushang_catalog.rs': '/services/catalog.json',
    'src-tauri/src/yushang_experience.rs': '/experience/v1/summary',
}
YUSHANG_LINKS = {'src/index.html', 'src/js/app.js', 'src/js/yushang-provider-primary.js',
                 'src-tauri/src/main.rs', 'collector/yushang_admin.html'}


def yushang_check():
    yushang_files = set(json.loads((YUSHANG_ROOT/'scripts/collector-files.json').read_text('utf-8')))
    assert {'yushang_updates.py', 'yushang_packs.py', 'yushang_manager.py', 'default-feeds.json'} <= yushang_files
    assert not any(yushang_name.startswith(('yushang_purchase', 'yushang_subscription', 'yushang_sources_')) for yushang_name in yushang_files)
    yushang_paths = [YUSHANG_ROOT/'collector'/yushang_name for yushang_name in yushang_files]
    for yushang_group in ('src', 'src-tauri/src'):
        yushang_paths.extend(yushang_p for yushang_p in (YUSHANG_ROOT/yushang_group).rglob('*')
                             if yushang_p.suffix in {'.rs', '.js', '.css', '.html'} and not yushang_p.name.endswith(('_tests.rs', 'bundle.js')))
    yushang_seen = set()
    for yushang_path in yushang_paths:
        yushang_rel = yushang_path.relative_to(YUSHANG_ROOT).as_posix()
        yushang_text = yushang_path.read_text('utf-8')
        if yushang_path.suffix == '.rs':
            yushang_text = re.split(r'(?m)^#\[cfg\(test\)\]\s*(?:pub\s+)?mod\s+', yushang_text)[0]
        assert not re.search(r'yushang_(?:subscription|purchase|sources_crypto|sources_public)|/admin/api/subscription|ANTITONE_SOURCES_|官方源订阅|Antitone Sources',yushang_text),yushang_rel
        for yushang_hit in re.finditer(r'''https?://(?:[a-z0-9.-]+\.)?antione\.cc(?=[:/"'\s]|$)[^\s"'`<>]*''',yushang_text,re.I):
            yushang_url = yushang_hit.group()
            if yushang_rel in YUSHANG_LINKS and yushang_url=='https://antione.cc/':
                continue  # Displayed homepage, opened by explicit user action only.
            assert yushang_rel in YUSHANG_TARGETS and yushang_url=='https://'+YUSHANG_SITE+YUSHANG_TARGETS[yushang_rel], (yushang_rel, 'unexpected site address')
            yushang_seen.add(yushang_rel)
    assert yushang_seen==set(YUSHANG_TARGETS),yushang_seen
    for yushang_name in ('collector/default-feeds.json','examples/reading-v1.json'):
        yushang_rows=json.loads((YUSHANG_ROOT/yushang_name).read_text('utf-8'))['sources']
        assert yushang_rows
        for yushang_row in yushang_rows:
            yushang_url=urlsplit(yushang_row['url'])
            assert yushang_url.scheme=='https' and yushang_url.hostname
            assert not ('.'+yushang_url.hostname.rstrip('.')).endswith('.'+YUSHANG_SITE)
    print('PASS: built-in service URLs, local source packs and independent feeds')


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('Assertions required')
    yushang_check()

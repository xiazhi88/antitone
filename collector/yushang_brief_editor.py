"""A briefing has a dated header, an unedited article, and separate input metadata."""
from datetime import datetime, timedelta, timezone


_YUSHANG_CN = timezone(timedelta(hours=8))
_YUSHANG_TITLES = {'premarket': '盘前早报', 'midday': '午间复盘', 'postmarket': '盘后复盘'}
_YUSHANG_HEADINGS = {'transmission': '消息与影响', 'structure': '盘面与分化',
                     'counter': '反证与替代解释', 'watch': '下一步怎么验证'}
_YUSHANG_REF_FIELDS = ('id', 'title', 'source', 'url', 'published_at')


def _yushang_time(yushang_raw):
    try:
        if isinstance(yushang_raw, str) and len(yushang_raw) <= 48:
            yushang_raw = datetime.fromisoformat(yushang_raw.replace('Z', '+00:00'))
        if isinstance(yushang_raw, datetime) and yushang_raw.utcoffset() is not None:
            return yushang_raw.astimezone(_YUSHANG_CN)
    except (ValueError, OverflowError):
        pass
    return None


def _yushang_text(yushang_value):
    # Only older JSON adapters need unpacking. Plain text is never normalized or reworded.
    if isinstance(yushang_value, str):
        return yushang_value if yushang_value.strip() else ''
    if isinstance(yushang_value, list):
        return '\n\n'.join(filter(None, (_yushang_text(v) for v in yushang_value)))
    if not isinstance(yushang_value, dict):
        return ''
    for yushang_key in ('final', 'text', 'markdown', 'content', 'body', 'report', 'sections'):
        if yushang_key in yushang_value:
            return _yushang_text(yushang_value[yushang_key])
    if 'entries' in yushang_value:
        yushang_heading = yushang_value.get('heading')
        yushang_body = _yushang_text(yushang_value['entries'])
        if yushang_body and isinstance(yushang_heading, str) and yushang_heading:
            return '## ' + yushang_heading + '\n\n' + yushang_body
        return yushang_body
    yushang_parts = []
    for yushang_key, yushang_label in _YUSHANG_HEADINGS.items():
        yushang_body = _yushang_text(yushang_value.get(yushang_key))
        if yushang_body:
            yushang_parts.extend(('## ' + yushang_label, yushang_body))
    return '\n\n'.join(yushang_parts)


def yushang_compose(yushang_kind, yushang_news_cutoff, yushang_cutoff, yushang_news, yushang_facts, yushang_final):
    """Attach the edition's actual time metadata; the whole article belongs to the writer."""
    if not isinstance(yushang_kind, str) or yushang_kind not in _YUSHANG_TITLES:
        raise ValueError('简报期次无效。')
    yushang_news_cutoff, yushang_cutoff = map(_yushang_time, (yushang_news_cutoff, yushang_cutoff))
    if (not yushang_news_cutoff or not yushang_cutoff or yushang_news_cutoff > yushang_cutoff
            or yushang_news_cutoff.date() != yushang_cutoff.date()
            or (yushang_news_cutoff < yushang_cutoff and yushang_kind != 'postmarket')):
        raise ValueError('简报观察截止无效。')
    yushang_body = _yushang_text(yushang_final)
    if not yushang_body.strip():
        raise ValueError('简报未返回可发布的正文。')
    yushang_stamp = f'{yushang_news_cutoff:%Y-%m-%d %H:%M:%S}（北京时间）。'
    yushang_parts = [f'# {_YUSHANG_TITLES[yushang_kind]} · {yushang_news_cutoff:%Y-%m-%d}']
    if yushang_cutoff > yushang_news_cutoff:
        yushang_parts.extend(('新闻截止：' + yushang_stamp,
            f'行情补充观察截止：{yushang_cutoff:%Y-%m-%d %H:%M:%S}（北京时间）。补采行情非原新闻截止时已知。'))
    else:
        yushang_parts.append('观察截止：' + yushang_stamp)
    # Metadata is the actual input set, never references or links supplied by the model.
    yushang_inputs = [{k: v[k] for k in _YUSHANG_REF_FIELDS} for v in yushang_news.values()]
    return '\n\n'.join([*yushang_parts, yushang_body]), yushang_inputs

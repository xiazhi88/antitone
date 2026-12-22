"""Read-only news aggregates. No inference, market download or invented price during overview reads."""
from __future__ import annotations

from collections import Counter
from contextlib import closing
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs
import re

from yushang_ai import _YUSHANG_LABELS
from yushang_markets import yushang_market_request

_YUSHANG_WINDOWS = {'30m': 30, '1h': 60, '2h': 120, '4h': 240, '8h': 480, '12h': 720,
                    '24h': 1440, '2d': 2880, '3d': 4320, '7d': 10080}
# Representative ETFs are not sector indices. Do not substitute an unrelated quote for missing coverage.
_YUSHANG_ETFS = {'sector.financials': 'sh512000', 'sector.technology': 'sh512480',
                 'sector.real_estate': 'sh512200', 'sector.defense': 'sh512660',
                 'sector.healthcare': 'sh512010', 'sector.consumer': 'sz159928',
                 'sector.new_energy': 'sh515030', 'sector.energy': 'sz159930'}


def _yushang_proxy(yushang_sector):
    if yushang_sector not in _YUSHANG_LABELS:
        raise ValueError('unknown sector')
    yushang_symbol = _YUSHANG_ETFS.get(yushang_sector)
    if not yushang_symbol:
        return {'sector': yushang_sector, 'quotes': [], 'note': '暂无代表性 ETF 行情', 'proxy': None}
    yushang_data = yushang_market_request('/v1/quotes', 'symbols='+yushang_symbol)
    return {**yushang_data, 'sector': yushang_sector, 'proxy': yushang_symbol, 'note': '代表性 ETF，非板块指数',
            'quotes': [{**q, 'proxy': yushang_symbol, 'is_proxy': True} for q in yushang_data['quotes']]}


class _YushangBucket:
    def __init__(self):
        self.count = self.previous = self.risk = self.important = self.scored = self.sent_n = 0
        self.sent_sum = self.weight = self.weighted = 0.0
        self.stories = Counter()
        self.tickers = Counter()
        self.markets = Counter()
        self.titles = {}

    def add(self, yushang_item, yushang_previous):
        if yushang_previous:
            self.previous += 1
            return
        self.count += 1
        yushang_story = yushang_item['story_id']
        self.stories[yushang_story] += 1
        self.titles[yushang_story] = yushang_item['story_title']
        self.tickers.update(set(yushang_item.get('verified_tickers') or []))
        self.markets.update(set(yushang_item.get('impact_markets') or []))
        yushang_importance = yushang_item.get('importance')
        yushang_sent = yushang_item.get('sentiment')
        if yushang_importance is not None:
            self.scored += 1
            if yushang_importance >= 4:
                self.important += 1
                if yushang_sent is not None and yushang_sent < 0:
                    self.risk += 1
        if yushang_sent is not None:
            self.sent_sum += yushang_sent
            self.sent_n += 1
            yushang_weight = yushang_item.get('finance_relevance') or 0
            self.weighted += yushang_sent*yushang_weight
            self.weight += yushang_weight

    def result(self, yushang_code):
        yushang_top = min(self.stories, key=lambda key: (-self.stories[key], key), default=None)
        return {'code': yushang_code, 'name': _YUSHANG_LABELS[yushang_code], 'status': 'active',
                'news_count': self.count, 'previous_count': self.previous, 'news_delta': self.count-self.previous,
                'cluster_count': len(self.stories), 'risk_count': self.risk, 'important_count': self.important,
                'quality': round(self.important/self.scored, 4) if self.scored else None,
                'sentiment_avg': round(self.sent_sum/self.sent_n, 4) if self.sent_n else None,
                'sentiment_weighted': round(self.weighted/self.weight, 4) if self.weight else None,
                'top_tickers': sorted(self.tickers, key=lambda k: (-self.tickers[k], k))[:10],
                'top_story_id': yushang_top, 'top_story_title': self.titles.get(yushang_top),
                'impact_counts': dict(self.markets)}


def yushang_overview(yushang_path, yushang_route, yushang_query, *, yushang_now=None, yushang_shared=None):
    from yushang_collector import (_YUSHANG_JOIN, _YUSHANG_ORDER, _yushang_iso,
                                   _yushang_public_item, yushang_db)
    yushang_match = re.fullmatch(r'/v1/sectors/(sector\.[a-z_]+)/quote', yushang_route)
    if yushang_match:
        if yushang_query:
            raise ValueError('sector quote does not accept query parameters')
        return _yushang_proxy(yushang_match[1])
    if yushang_route not in ('/v1/themes/overview','/v1/sectors/overview'):
        raise ValueError('unknown overview')
    yushang_args = parse_qs(yushang_query, keep_blank_values=True, max_num_fields=1)
    yushang_window = yushang_args.get('window',['2h'])[0]
    if set(yushang_args)-{'window'} or yushang_window not in _YUSHANG_WINDOWS:
        raise ValueError('invalid window')
    yushang_kind = 'theme' if '/themes/' in yushang_route else 'sector'
    yushang_end = yushang_now or datetime.now(timezone.utc)
    yushang_step = timedelta(minutes=_YUSHANG_WINDOWS[yushang_window])
    yushang_start = _yushang_iso(yushang_end-yushang_step)
    yushang_buckets = {c:_YushangBucket() for c in _YUSHANG_LABELS if c.startswith(yushang_kind+'.')}
    yushang_sql = _YUSHANG_JOIN + ''' WHERE n.yushang_published_at >= ? AND n.yushang_published_at < ?
        AND (a.news_id IS NOT NULL OR t.sector IS NOT NULL)''' + _YUSHANG_ORDER
    with closing(yushang_shared.connect() if yushang_shared is not None else yushang_db(yushang_path, yushang_read_only=True)) as yushang_conn:
        for yushang_row in yushang_conn.execute(yushang_sql, (_yushang_iso(yushang_end-2*yushang_step), _yushang_iso(yushang_end))):
            yushang_item = _yushang_public_item(yushang_row, yushang_row['yushang_story_id'], yushang_row['yushang_story_title'])
            for yushang_code in set(yushang_item.get(yushang_kind+'_codes',[])):
                if yushang_code in yushang_buckets:
                    yushang_buckets[yushang_code].add(yushang_item, yushang_row['yushang_published_at'] < yushang_start)
    yushang_rows = [b.result(c) for c,b in yushang_buckets.items()]
    if yushang_kind=='sector':
        for yushang_result in yushang_rows:
            yushang_result['sector'] = yushang_result['code']
    yushang_rows.sort(key=lambda row:(-row['news_count'],-row['important_count'],row['code']))
    return {'window': yushang_window,'since': yushang_start,'as_of': _yushang_iso(yushang_end),
            'time_basis':'published_at',yushang_kind+'s': yushang_rows}

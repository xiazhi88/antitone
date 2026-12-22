"""Project collector public items into typed, evidence-aware news fields.

The projection performs no I/O, including no model call. The bundled v3
vocabulary is loaded once at import. Source fields and the raw model annotation
are preserved; a top-level instrument is still a model claim, not a verified
symbol. Source routing, direct model claims and spillover edges are distinct.
"""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import re
from urllib.parse import urlsplit


_YUSHANG_SCHEMA = json.loads(Path(__file__).with_name('yushang_annotation_v3.json').read_text(encoding='utf-8'))
_YUSHANG_LABELS = _YUSHANG_SCHEMA['labels']
_YUSHANG_EVENT_DESC = _YUSHANG_SCHEMA['tool']['function']['parameters']['properties']['items']['items']['properties']['event_type']['description']
_YUSHANG_EVENTS = frozenset(re.findall(r'event\.[a-z_]+', _YUSHANG_EVENT_DESC))
_YUSHANG_SECTOR_NAMES = {yushang_name: yushang_code for yushang_code, yushang_name in _YUSHANG_LABELS.items()
                        if yushang_code.startswith('sector.')}
# cn_macro is a deterministic domestic-channel routing code, not a v3 model label.
_YUSHANG_SOURCE_MARKETS = frozenset(yushang_code for yushang_code in _YUSHANG_LABELS
                                    if yushang_code.startswith('market.')) | {'market.cn_macro'}
_YUSHANG_DIRECTIONS = ('positive', 'negative', 'neutral')
_YUSHANG_EQUITY_FORMATS = {
    'market.cn_equity': (r'[0-9]{6}', ('XSHG', 'XSHE', 'XBEI')),
    'market.hk_equity': (r'[0-9]{1,5}', ('XHKG',)),
    'market.us_equity': (r'[A-Z]{1,6}(?:[.][AB])?', ('XNAS', 'XNYS', 'XASE', 'ARCX', 'OTCM', 'CBOE', 'BATS',
                                        'BATY', 'IEXG', 'MEMX', 'XNGS', 'XNMS', 'XNCM')),
}
# Terms are evidence gates, not label generators. Use the publisher's text only,
# not model summaries, entity names, labels or explanations. Unknown wording
# cannot by itself add a theme.
_YUSHANG_THEME_TERMS = {
    'theme.ai_app': r'人工智能|生成式\s*AI|大模型|智能体|机器学习|深度学习|AI\s*(?:模型|应用|助理|助手|产品|代理|智能体|平台|治理|质检|检测|诊断|研发|赋能|驱动)|(?:采用|引入|使用|部署)\s*AI\b|\b(?:AI[- ]powered|ChatGPT|LLMs?|generative AI|artificial intelligence|machine learning)\b',
    'theme.ai_device': r'AI\s*(?:手机|电脑|眼镜|PC|终端|可穿戴|phone|glasses|devices?)|端侧\s*(?:AI|模型)|\bon[- ]device AI\b',
    'theme.autonomous_driving': r'自动驾驶|辅助驾驶|无人驾驶|智能驾驶|智驾|激光雷达|\b(?:self-driving|autonomous driving|robotaxis?|ADAS|lidar)\b',
    'theme.brain_computer': r'脑机接口|脑机交互|\bbrain[- ]computer interface\b',
    'theme.chip_domestic': r'半导体|芯片|晶圆|光刻|先进封装|\b(?:semiconductors?|wafers?|lithography|advanced packaging)\b',
    'theme.commercial_space': r'商业航天|商业卫星|商业火箭|卫星互联网|卫星组网|\b(?:commercial space|satellite internet|satellite constellation)\b',
    'theme.computing': r'数据中心|服务器|光模块|智算|云算力|算力集群|算力基建|\b(?:data cent(?:ers?|res?)|AI servers?|optical transceivers?|compute clusters?)\b',
    'theme.energy_storage': r'储能|\b(?:energy storage|grid[- ]scale batteries|battery storage)\b',
    'theme.innovative_drug': r'创新药|新药|原研药|临床(?:试验|数据)|\b(?:novel drugs?|innovative drugs?|clinical trials?)\b',
    'theme.low_altitude': r'低空经济|无人机|飞行汽车|通用航空|\b(?:drones?|eVTOL)\b',
    'theme.merger': r'收购|合并|要约|借壳|重大资产重组|控制权(?:变更|转让)|\b(?:mergers?|acquisitions?|takeovers?|tender offer)\b',
    'theme.nuclear': r'核电|核能|核燃料|可控核聚变|聚变(?:装置|反应堆)|\bnuclear (?:power|energy|fuel|fusion)\b',
    'theme.quantum': r'量子(?:计算|通信|测量|芯片|科技)|\bquantum (?:computing|communications?|sensing)\b',
    'theme.rare_metals': r'稀土|战略小金属|钨|锑|钼|锗|镓|\b(?:rare earths?|tungsten|antimony|molybdenum|germanium|gallium)\b',
    'theme.rate_cut': r'降息|降准|货币宽松|鸽派|\b(?:rate cuts?|cut(?:s|ting)? rates?|monetary easing|dovish)\b',
    'theme.rate_hike': r'加息|缩表|货币紧缩|鹰派|\b(?:rate hikes?|rais(?:e|es|ing) rates?|monetary tightening|hawkish)\b',
    'theme.robot': r'机器人|具身智能|\b(?:robots?|robotics|embodied AI)\b',
    'theme.solid_battery': r'(?:半|全)?固态(?:锂|动力)?电池|\bsolid[- ]state (?:battery|batteries)\b',
    'theme.stablecoin': r'稳定币|数字人民币|资产代币化|数字资产(?:监管|牌照)|\b(?:stablecoins?|asset tokeni[sz]ation|digital yuan)\b',
}
_YUSHANG_THEME_EVIDENCE = {yushang_code: re.compile(yushang_term, re.I)
                           for yushang_code, yushang_term in _YUSHANG_THEME_TERMS.items()}
_YUSHANG_BATTERY = re.compile(r'动力电池|锂电池|锂离子电池|电芯|\b(?:EV batter(?:y|ies)|battery cells?)\b', re.I)
_YUSHANG_AI_ACTION = re.compile(
    r'(?:采用|引入|使用|部署|推出|上线|基于|应用|运用)\s*(?:人工智能|大模型|智能体|机器学习|AI)'
    r'|AI\s*(?:质检|检测|诊断|助理|助手)'
    r'|\b(?:deploy\w*|us(?:e|es|ing)|launch\w*|apply\w*)\s+(?:AI|artificial intelligence|LLMs?|machine learning)\b'
    r'|\bAI[- ]powered\b', re.I)
_YUSHANG_THEME_OFF_SCOPE = frozenset({'event.buyback', 'event.listing_status', 'event.shareholder_change',
                                       'event.guidance', 'event.regulatory_action', 'event.filing'})
_YUSHANG_RATE_OPPOSITE = {'theme.rate_cut': 'theme.rate_hike', 'theme.rate_hike': 'theme.rate_cut'}
_YUSHANG_MARKET_TERMS = {
    'market.cn_equity': r'A股|沪深两市|沪指|深成指|上证指数|沪深300|北交所|\b(?:A-shares|Shanghai Composite)\b',
    'market.hk_equity': r'港股|恒生指数|恒生科技指数|\b(?:Hang Seng|Hong Kong stocks)\b',
    'market.us_equity': r'美股|标普(?:500|五百)|纳斯达克(?:综合)?指数|道琼斯(?:指数)?|\b(?:S&P 500|Dow Jones|US stocks|Wall Street stocks)\b',
    'market.us_treasury': r'美债|美国国债|\b(?:U\.?S\.? Treasury|U\.?S\.? Treasuries)\b',
    'market.cn_bond': r'中国国债|中国债券|中国债市|\bChinese government bonds\b',
    'market.usd': r'美元指数|美元兑|兑美元|离岸人民币|在岸人民币|\b(?:dollar index|USD/CNY|USD/CNH)\b',
    'market.gold': r'金价|黄金期货|黄金现货|现货黄金|银价|白银期货|\b(?:gold|silver) (?:prices?|futures|spot)\b|\bspot gold\b',
    'market.oil': r'原油|油价|布伦特|石油期货|\b(?:crude oil|Brent crude|WTI crude)\b',
    'market.crypto': r'比特币|以太坊|加密货币|\b(?:Bitcoin|Ether|cryptocurrencies|cryptocurrency)\b',
}
_YUSHANG_MARKET_EVIDENCE = {yushang_code: re.compile(yushang_term, re.I)
                            for yushang_code, yushang_term in _YUSHANG_MARKET_TERMS.items()}
_YUSHANG_TRANSFER = re.compile(
    r'传导|外溢|波及|利[好空]|影响|冲击|拖累|提振|压制|受益|\b(?:spillover|may affect|may weigh on|could hit)\b', re.I)
# Source category is not present for generic RSS public items. Use only a
# handful of known presets with matching publisher hosts, not name keywords.
_YUSHANG_PRESET_FINANCE = {'中国新闻网财经': ('chinanews.com.cn', 'chinanews.com'),
                          'HKEX News Releases': ('hkex.com.hk',),
                          'Federal Reserve Monetary Policy': ('federalreserve.gov',),
                          'SEC Press Releases': ('sec.gov',), 'CNBC Markets': ('cnbc.com',)}
_YUSHANG_FINANCE_TERMS = tuple(re.compile(yushang_pattern, re.I) for yushang_pattern in (
    r'\b(?:stocks?|shares?|equit(?:y|ies)|bonds?|forex|dividends?|buybacks?|IPOs?)\b|股市|股价|证券|分红|回购|招股|国债|期货|汇率|降息|加息|降准',
    r'\b(?:earnings|revenue|profit|inflation|interest rates?|central banks?|GDP|tariffs?)\b|财报|营收|净利润|通胀|利率|央行|美联储|国内生产总值|关税|业绩预告',
    r'\b(?:fundraising|acquisitions?|mergers?|monetary policy|commodity futures)\b|定向增发|可转债|融资|并购|货币政策|沪深两市|黄金现货|原油期货',
))


def _yushang_text(yushang_value) -> str:
    return yushang_value.strip() if isinstance(yushang_value, str) else ''


def _yushang_list(yushang_value) -> list:
    return yushang_value if isinstance(yushang_value, list) else []


def _yushang_unit_interval(yushang_value):
    return yushang_value if type(yushang_value) in (int, float) and 0 <= yushang_value <= 1 else None


def _yushang_theme_flags(yushang_code, yushang_body, yushang_event_type, yushang_content_type):
    if yushang_code == 'theme.ai_app' and _YUSHANG_BATTERY.search(yushang_body):
        # In battery news a generic AI mention isn't an application. Require
        # a concrete AI action in the title or in a sentence about batteries.
        yushang_title = yushang_body.split('\n', 1)[0]
        yushang_same_sentence = any(_YUSHANG_BATTERY.search(yushang_sentence) and _YUSHANG_AI_ACTION.search(yushang_sentence)
                                    for yushang_sentence in re.split(r'[。！？；.!?;\n]', yushang_body))
        if not (_YUSHANG_AI_ACTION.search(yushang_title) or yushang_same_sentence):
            return 'theme_cross_industry:' + yushang_code
    if ((yushang_event_type in _YUSHANG_THEME_OFF_SCOPE)
            or yushang_event_type == 'event.earnings' and yushang_code == 'theme.ai_app'):
        return 'theme_event_mismatch:' + yushang_code
    # A pure price move may name the sector exactly, so a keyword hit is not enough.
    if (yushang_event_type == 'event.market_move' or yushang_content_type == 'market_wrap') and not re.search(
            r'发布|投产|扩产|临床|获批|中标|签约|订单|产业政策|\b(?:approval|contract award|production starts?)\b',
            yushang_body, re.I):
        return 'theme_market_wrap:' + yushang_code
    yushang_evidence = _YUSHANG_THEME_EVIDENCE.get(yushang_code)
    if not yushang_evidence or not yushang_evidence.search(yushang_body):
        return 'theme_no_source_evidence:' + yushang_code
    if yushang_code in _YUSHANG_RATE_OPPOSITE and _YUSHANG_THEME_EVIDENCE[
            _YUSHANG_RATE_OPPOSITE[yushang_code]].search(yushang_body):
        return 'theme_direction_ambiguous:' + yushang_code
    return None


def _yushang_taxonomy(yushang_item, yushang_ai, yushang_body, yushang_event_type, yushang_non_finance, yushang_flags):
    yushang_topics, yushang_sectors, yushang_themes = [], [], []
    for yushang_value in _yushang_list(yushang_ai.get('taxonomy_codes')):
        yushang_code = _yushang_text(yushang_value)
        if yushang_code in _YUSHANG_LABELS and yushang_code.startswith('topic.'):
            if yushang_code not in yushang_topics:
                yushang_topics.append(yushang_code)
        elif yushang_code in _YUSHANG_LABELS and yushang_code.startswith('sector.'):
            if yushang_code not in yushang_sectors:
                yushang_sectors.append(yushang_code)
        else:
            yushang_flags.append('invalid_taxonomy_code')
    if len(yushang_topics) > 1 or len(yushang_sectors) > 2:
        yushang_flags.append('taxonomy_cardinality')
    # Preserve older human-readable labels, but only exact known sector labels
    # can contribute a code. V3 uses its own taxonomy plus separate source labels.
    yushang_legacy_key = 'source_sectors' if yushang_ai else 'sectors'
    for yushang_value in _yushang_list(yushang_item.get(yushang_legacy_key)):
        yushang_label = _yushang_text(yushang_value)
        yushang_code = _YUSHANG_SECTOR_NAMES.get(yushang_label, yushang_label)
        if yushang_code in _YUSHANG_LABELS and yushang_code.startswith('sector.') and yushang_code not in yushang_sectors:
            yushang_sectors.append(yushang_code)
    for yushang_theme in _yushang_list(yushang_ai.get('themes')):
        if not isinstance(yushang_theme, dict):
            yushang_flags.append('invalid_theme_code')
            continue
        yushang_code = _yushang_text(yushang_theme.get('code'))
        if yushang_code not in _YUSHANG_LABELS or not yushang_code.startswith('theme.'):
            yushang_flags.append('invalid_theme_code')
            continue
        yushang_confidence = _yushang_unit_interval(yushang_theme.get('confidence'))
        if yushang_confidence is None or yushang_confidence < 0.6:
            yushang_flags.append('theme_low_or_missing_confidence:' + yushang_code)
            continue
        yushang_issue = _yushang_theme_flags(yushang_code, yushang_body, yushang_event_type, yushang_ai.get('content_type'))
        if yushang_issue:
            yushang_flags.append(yushang_issue)
        elif yushang_code not in yushang_themes:
            yushang_themes.append(yushang_code)
    if yushang_non_finance:
        if yushang_topics or yushang_sectors or yushang_themes:
            yushang_flags.append('non_finance_taxonomy_conflict')
        return [], [], []
    if yushang_ai and not yushang_topics:
        yushang_flags.append('missing_topic')
    return yushang_topics[:1], yushang_sectors[:2], yushang_themes[:3]


def _yushang_markets(yushang_item, yushang_ai, yushang_source, yushang_title, yushang_summary, yushang_non_finance, yushang_flags):
    yushang_title_claims = [yushang_code for yushang_code, yushang_matcher in _YUSHANG_MARKET_EVIDENCE.items()
                            if yushang_matcher.search(yushang_title)]
    yushang_summary_claims = [yushang_code for yushang_code, yushang_matcher in _YUSHANG_MARKET_EVIDENCE.items()
                              if yushang_matcher.search(yushang_summary)]
    yushang_transfer_title = bool(_YUSHANG_TRANSFER.search(yushang_title))
    yushang_transfer_summary = bool(_YUSHANG_TRANSFER.search(yushang_summary))
    yushang_source_name = yushang_source.get('name')
    # The Sina adapter's markets are title hints, unlike fixed-coverage official
    # feeds; they do not by themselves declare an origin or an impact edge.
    yushang_is_sina = yushang_source_name == '新浪财经 7×24 快讯'
    yushang_source_tags = list(dict.fromkeys(
        yushang_code for yushang_code in _yushang_list(yushang_item.get('markets'))
        if isinstance(yushang_code, str) and yushang_code in _YUSHANG_SOURCE_MARKETS))
    yushang_source_markets = yushang_source_tags if not yushang_is_sina else []
    yushang_edges = {}
    for yushang_value in _yushang_list(yushang_ai.get('market_impacts')):
        if not isinstance(yushang_value, dict):
            yushang_flags.append('invalid_market_impact')
            continue
        yushang_code = _yushang_text(yushang_value.get('market_code'))
        yushang_relation = _yushang_text(yushang_value.get('relation'))
        if (yushang_code not in _YUSHANG_LABELS or not yushang_code.startswith('market.')
                or yushang_relation not in ('direct', 'spillover')):
            yushang_flags.append('invalid_market_impact')
            continue
        yushang_rationale = _yushang_text(yushang_value.get('rationale'))
        if yushang_relation == 'spillover' and not yushang_rationale:
            yushang_flags.append('spillover_without_rationale:' + yushang_code)
            continue
        yushang_key = (yushang_code, yushang_relation)
        if yushang_key in yushang_edges:
            continue
        yushang_edge = {'market_code': yushang_code, 'relation': yushang_relation}
        yushang_direction = yushang_value.get('direction')
        if yushang_direction in _YUSHANG_DIRECTIONS:
            yushang_edge['direction'] = yushang_direction
        for yushang_field in ('strength', 'confidence'):
            yushang_value_score = _yushang_unit_interval(yushang_value.get(yushang_field))
            if yushang_value_score is not None:
                yushang_edge[yushang_field] = yushang_value_score
        if yushang_rationale:
            yushang_edge['rationale'] = yushang_rationale
        yushang_edges[yushang_key] = yushang_edge
    yushang_native_candidates = []
    for yushang_code, yushang_relation in yushang_edges:
        if yushang_relation != 'direct':
            continue
        if (yushang_code in yushang_source_markets or
                (not yushang_transfer_title and yushang_title_claims == [yushang_code]) or
                (not yushang_title_claims and not yushang_transfer_summary and yushang_summary_claims == [yushang_code])):
            yushang_native_candidates.append(yushang_code)
        else:
            yushang_flags.append('direct_without_native_evidence:' + yushang_code)
    if yushang_non_finance and yushang_edges:
        yushang_flags.append('non_finance_market_conflict')
        yushang_edges.clear()
        yushang_native_candidates = []
    if len(yushang_source_markets) == 1:
        yushang_native, yushang_basis = yushang_source_markets, 'source'
    elif len(yushang_source_markets) > 1:
        yushang_native, yushang_basis = yushang_source_markets, 'source_multiple'
    elif len(yushang_native_candidates) == 1:
        yushang_native, yushang_basis = yushang_native_candidates, 'direct_text'
    elif (yushang_is_sina and not yushang_non_finance and not yushang_transfer_title
          and len(yushang_source_tags) == 1 and yushang_title_claims == yushang_source_tags
          and (yushang_source_tags[0], 'spillover') not in yushang_edges):
        yushang_native, yushang_basis = yushang_source_tags, 'source_text'
    else:
        yushang_native, yushang_basis = [], 'unknown'
    # A single explicit publisher headline can identify the instrument even
    # before an AI pass. Do not infer an equity market from language or country.
    if (not yushang_native and not yushang_non_finance and not yushang_transfer_title
            and len(yushang_title_claims)==1 and not yushang_is_sina
            and (yushang_title_claims[0], 'spillover') not in yushang_edges
            and not any(k[1]=='direct' and k[0]!=yushang_title_claims[0] for k in yushang_edges)):
        yushang_native, yushang_basis = yushang_title_claims, 'source_text'
    yushang_market_impacts = list(yushang_edges.values())[:3]
    return dict(origin_market=yushang_native[0] if len(yushang_native) == 1 else None,
                markets=yushang_native, market_basis=yushang_basis, market_impacts=yushang_market_impacts,
                impact_markets=[yushang_edge['market_code'] for yushang_edge in yushang_market_impacts],
                impact_relations=[yushang_edge['relation'] for yushang_edge in yushang_market_impacts])


def _yushang_project_objects(yushang_ai):
    yushang_entities = list(dict.fromkeys(
        yushang_name for yushang_value in _yushang_list(yushang_ai.get('entities')) if isinstance(yushang_value, dict)
        if (yushang_name := _yushang_text(yushang_value.get('canonical_name')))))
    yushang_instruments = {}
    for yushang_value in _yushang_list(yushang_ai.get('instruments')):
        if not isinstance(yushang_value, dict):
            continue
        yushang_symbol = _yushang_text(yushang_value.get('symbol'))
        yushang_code = _yushang_text(yushang_value.get('market_code'))
        yushang_exchange = _yushang_text(yushang_value.get('exchange'))
        yushang_role = _yushang_text(yushang_value.get('role'))
        yushang_direction = _yushang_text(yushang_value.get('direction'))
        yushang_symbol_pattern, yushang_exchanges = _YUSHANG_EQUITY_FORMATS.get(yushang_code, (r'[A-Z0-9]{1,16}', ()))
        if (yushang_code not in _YUSHANG_LABELS or not yushang_code.startswith('market.')
                or not re.fullmatch(yushang_symbol_pattern, yushang_symbol)
                or (yushang_symbol.isdecimal() and (len(yushang_symbol) == 10 or not yushang_symbol.strip('0')))
                or yushang_exchange == 'XXXX'
                or (yushang_exchange and (not re.fullmatch(r'[A-Z]{4}', yushang_exchange)
                    or (yushang_exchanges and yushang_exchange not in yushang_exchanges)))):
            continue
        yushang_instrument = {'symbol': yushang_symbol, 'market_code': yushang_code}
        if 'exchange' in yushang_value:
            yushang_instrument['exchange'] = yushang_exchange
        if yushang_role in ('subject', 'counterparty', 'mentioned', 'analyst'):
            yushang_instrument['role'] = yushang_role
        if yushang_direction in _YUSHANG_DIRECTIONS:
            yushang_instrument['direction'] = yushang_direction
        yushang_instruments.setdefault((yushang_symbol, yushang_code, yushang_exchange, yushang_role), yushang_instrument)
    yushang_chain = []
    for yushang_value in _yushang_list(yushang_ai.get('spillover_chain'))[:8]:
        if not isinstance(yushang_value, dict) or not (yushang_node := _yushang_text(yushang_value.get('node'))):
            continue
        yushang_step = {'node': yushang_node}
        for yushang_field in ('kind', 'market', 'direction', 'effect'):
            yushang_text = _yushang_text(yushang_value.get(yushang_field))
            if yushang_text and (yushang_field != 'direction' or yushang_text in _YUSHANG_DIRECTIONS):
                yushang_step[yushang_field] = yushang_text
        yushang_confidence = _yushang_unit_interval(yushang_value.get('confidence'))
        if yushang_confidence is not None:
            yushang_step['confidence'] = yushang_confidence
        yushang_chain.append(yushang_step)
    return yushang_entities, list(yushang_instruments.values()), yushang_chain


def _yushang_finance(yushang_source, yushang_body, yushang_source_market, yushang_candidate, yushang_non_finance):
    yushang_baseline = 0.18
    try:
        yushang_host = urlsplit(_yushang_text(yushang_source.get('url'))).hostname or ''
    except ValueError:
        yushang_host = ''
    yushang_domains = _YUSHANG_PRESET_FINANCE.get(_yushang_text(yushang_source.get('name')), ())
    if yushang_source_market or any(yushang_host == yushang_domain or yushang_host.endswith('.' + yushang_domain)
                                    for yushang_domain in yushang_domains):
        yushang_baseline = 0.90
    elif yushang_host == 'techcrunch.com' or yushang_host.endswith('.techcrunch.com'):
        yushang_baseline = 0.35
    # Each distinct class of evidence counts once, so repeated terms do not
    # boost the score. The model may lower this evidence ceiling, never raise it.
    yushang_ceiling = min(1.0, yushang_baseline + 0.12 * sum(
        bool(yushang_pattern.search(yushang_body)) for yushang_pattern in _YUSHANG_FINANCE_TERMS))
    if yushang_non_finance:
        yushang_ceiling = min(yushang_ceiling, 0.18)
    return round(yushang_ceiling if yushang_candidate is None else min(yushang_ceiling, yushang_candidate), 4)


_YUSHANG_EQUITY_RINGS = {'market.cn_equity': 'cn', 'market.us_equity': 'us', 'market.hk_equity': 'hk'}
_YUSHANG_REGION_RINGS = {'CN': 'cn', 'US': 'us', 'HK': 'hk'}
_YUSHANG_MACRO_CUES = re.compile(
    r'货币政策|美联储|央行|统一大市场|宏观经济|国际贸易|关税|通胀|汇率|降息|加息|降准|利率决议|国内生产总值|地缘政治'
    r'|\b(?:federal reserve|fomc|monetary policy|central banks?|interest rates?|inflation|gdp|tariffs?)\b', re.I)
_YUSHANG_MACRO_TOPIC = {'topic.macro','topic.geopolitics','topic.monetary_policy'}
_YUSHANG_MACRO_EVENT = {'event.monetary_policy','event.macro_data','event.geopolitical_risk'}


def _yushang_radar(yushang_item, yushang_ai):
    """Editorial placement, never an assertion of origin or stock ownership."""
    def yushang_route(yushang_ring, yushang_basis, yushang_sector=None):
        return dict(radar_market=yushang_ring, radar_basis=yushang_basis, radar_sector=yushang_sector,
                    radar_eligible=bool(yushang_ring and yushang_sector))

    if yushang_item['classification_status'] != 'classified':
        return yushang_route(None, yushang_item['classification_status'])
    if yushang_ai.get('content_type') == 'promo':
        return yushang_route(None, 'promo')
    yushang_topics = set(yushang_item['topic_codes'])
    yushang_event = yushang_item.get('event_type')
    yushang_sectors = yushang_item['sector_codes']
    yushang_macro = bool(yushang_topics & _YUSHANG_MACRO_TOPIC or yushang_event in _YUSHANG_MACRO_EVENT)
    yushang_sector = yushang_sectors[0] if yushang_sectors else ('sector.macro' if yushang_macro else None)
    if not yushang_sector:
        return yushang_route(None,'no_sector')
    yushang_origin = yushang_item.get('origin_market')
    yushang_region = _YUSHANG_REGION_RINGS.get(yushang_ai.get('region'))
    yushang_body = _yushang_text(yushang_item.get('title'))+' '+_yushang_text(yushang_item.get('summary'))
    yushang_direct = {v['market_code'] for v in yushang_item['market_impacts'] if v['relation']=='direct'}
    if (yushang_sector=='sector.macro' or yushang_event in _YUSHANG_MACRO_EVENT or
            yushang_topics & {'topic.geopolitics','topic.monetary_policy'} or
            (yushang_macro and not yushang_item['verified_tickers']) or
            ('sector.macro' in yushang_sectors and _YUSHANG_MACRO_CUES.search(yushang_body) and not yushang_origin
             and not yushang_direct and not yushang_item['verified_tickers'])):
        return yushang_route('macro','macro_subject',yushang_sector)
    if yushang_origin:
        return yushang_route(_YUSHANG_EQUITY_RINGS.get(yushang_origin,'macro'),'origin',yushang_sector)
    if yushang_item['verified_tickers']:
        return yushang_route('cn','source_security',yushang_sector)
    yushang_subjects = {i['market_code'] for i in yushang_item['instruments'] if i.get('role')=='subject'
                        and i['market_code'] in _YUSHANG_EQUITY_RINGS}
    if len(yushang_subjects)==1 and (not yushang_direct or yushang_subjects <= yushang_direct):
        return yushang_route(_YUSHANG_EQUITY_RINGS[next(iter(yushang_subjects))],'subject_security',yushang_sector)
    if len(yushang_direct)==1 and not yushang_subjects:
        return yushang_route(_YUSHANG_EQUITY_RINGS.get(next(iter(yushang_direct)),'macro'),'direct_market',yushang_sector)
    if yushang_subjects or yushang_direct or len(yushang_item['markets'])>1:
        return yushang_route(None,'ambiguous_market')
    if yushang_region and (yushang_topics or yushang_event or yushang_item['entities']):
        return yushang_route(yushang_region,'regional_industry',yushang_sector)
    if yushang_sector=='sector.energy' and _YUSHANG_MARKET_EVIDENCE['market.oil'].search(yushang_body):
        return yushang_route('macro','commodity',yushang_sector)
    return yushang_route(None,'no_market')


def yushang_enrich(yushang_item: dict) -> dict:
    """Accept the full `_yushang_public_item` result; return a detached dict.

    `markets` is native-only. `impact_markets`/`impact_relations` are parallel
    projections of `market_impacts`, not fallbacks for native placement.
    `market_basis`: source, source_multiple, source_text, direct_text, or unknown.
    Legacy `tickers` is kept in-place; only `verified_tickers` represents a
    verified identifier. Missing scalar scores are null, not neutral defaults.
    """
    yushang_result = deepcopy(yushang_item)
    yushang_raw_ai = yushang_item.get('ai_annotation')
    yushang_ai = yushang_raw_ai if isinstance(yushang_raw_ai, dict) and yushang_raw_ai.get('schema_version') == 3 else {}
    yushang_annotated = bool(yushang_ai) or yushang_item.get('annotation_source') == 'collector_ai' or bool(
        yushang_item.get('ai_summary') or yushang_item.get('ai_tickers') or yushang_item.get('ai_sectors'))
    yushang_non_finance = yushang_ai.get('content_type') == 'non_finance'
    yushang_source = yushang_item.get('source') if isinstance(yushang_item.get('source'), dict) else {}
    yushang_title = _yushang_text(yushang_item.get('title'))
    yushang_summary = _yushang_text(yushang_item.get('summary'))
    yushang_body = yushang_title + '\n' + yushang_summary
    yushang_flags = [yushang_flag for yushang_value in _yushang_list(yushang_ai.get('quality_flags'))
                      if (yushang_flag := _yushang_text(yushang_value))]
    yushang_source_event = _yushang_text(yushang_item.get('event_type'))
    yushang_model_event = _yushang_text(yushang_ai.get('event_type'))
    if yushang_model_event and yushang_model_event not in _YUSHANG_EVENTS:
        yushang_flags.append('invalid_event_type')
    # Filing is the exchange adapters' default envelope, not necessarily the
    # event itself. Their specific regulatory/policy/data tags take precedence.
    if yushang_source_event in _YUSHANG_EVENTS - {'event.unclassified', 'event.filing'}:
        yushang_event = yushang_source_event
    elif not yushang_non_finance and yushang_model_event in _YUSHANG_EVENTS - {'event.unclassified'}:
        yushang_event = yushang_model_event
    elif yushang_source_event in _YUSHANG_EVENTS:
        yushang_event = yushang_source_event
    else:
        yushang_event = yushang_model_event if yushang_model_event == 'event.unclassified' else None
    yushang_topics, yushang_sectors, yushang_themes = _yushang_taxonomy(
        yushang_item, yushang_ai, yushang_body, yushang_event, yushang_non_finance, yushang_flags)
    yushang_codes = yushang_topics + yushang_sectors + yushang_themes
    yushang_status = ('non_finance' if yushang_non_finance else 'classified' if yushang_codes else
                      'unclassified' if yushang_annotated else 'unannotated')
    yushang_market_fields = _yushang_markets(yushang_item, yushang_ai, yushang_source, yushang_title, yushang_summary,
                                           yushang_non_finance, yushang_flags)
    yushang_relevance_input = yushang_ai.get('finance_relevance')
    yushang_model_relevance = _yushang_unit_interval(yushang_relevance_input)
    if yushang_relevance_input is not None and yushang_model_relevance is None:
        yushang_flags.append('invalid_finance_relevance')
    yushang_relevance = _yushang_finance(yushang_source, yushang_body,
                                        yushang_market_fields['market_basis'] in ('source', 'source_multiple'),
                                        yushang_model_relevance, yushang_non_finance)
    yushang_result['finance_relevance_basis'] = 'rule_and_model' if yushang_model_relevance is not None else 'rule'
    yushang_raw_importance = yushang_item.get('importance_raw', yushang_item.get('importance', yushang_ai.get('importance')))
    if type(yushang_raw_importance) is not int or not 1 <= yushang_raw_importance <= 5:
        if yushang_raw_importance is not None:
            yushang_flags.append('invalid_importance')
        yushang_raw_importance = None
    yushang_cap = 2 if yushang_relevance < 0.25 else 3 if yushang_relevance < 0.50 else 5
    yushang_importance = min(yushang_raw_importance, yushang_cap) if yushang_raw_importance is not None else None
    yushang_entities, yushang_instruments, yushang_chain = _yushang_project_objects(yushang_ai)
    yushang_source_tickers = yushang_item.get('source_tickers')
    if 'source_tickers' not in yushang_item and not yushang_annotated and not yushang_item.get('ai_tickers'):
        # _yushang_public_item only has source tickers when no annotation was applied.
        yushang_source_tickers = yushang_item.get('tickers')
    yushang_verified = list(dict.fromkeys(yushang_ticker for yushang_ticker in _yushang_list(yushang_source_tickers)
                                         if isinstance(yushang_ticker, str) and re.fullmatch(r'[0-9]{6}', yushang_ticker)))
    yushang_result.setdefault('source_tickers', deepcopy(_yushang_list(yushang_source_tickers)))
    yushang_result.setdefault('ai_tickers', [])
    yushang_result.setdefault('tickers', [])
    yushang_old_sectors = [yushang_label for yushang_label in _yushang_list(yushang_item.get('sectors'))
                          if isinstance(yushang_label, str)]
    yushang_result.update(
        **yushang_market_fields, classification_status=yushang_status, classification_flags=list(dict.fromkeys(yushang_flags)),
        taxonomy_codes=yushang_codes, topic_codes=yushang_topics, sector_codes=yushang_sectors, theme_codes=yushang_themes,
        sectors=list(dict.fromkeys(yushang_old_sectors + [_YUSHANG_LABELS[yushang_code] for yushang_code in yushang_sectors])),
        verified_tickers=yushang_verified, entities=yushang_entities, instruments=yushang_instruments,
        spillover_chain=yushang_chain, event_type=yushang_event,
        title_zh=(yushang_item.get('title') if re.search(r'[\u3400-\u9fff]', yushang_title)
                  else _yushang_text(yushang_ai.get('title_zh')) or None),
        finance_relevance=yushang_relevance, importance_raw=yushang_raw_importance, importance=yushang_importance,
    )
    yushang_result.update(_yushang_radar(yushang_result, yushang_ai))
    return yushang_result

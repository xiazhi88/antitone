"""Conservative, stdlib-only event matching for RSS/Atom headlines."""
from __future__ import annotations

import dataclasses
import re
import unicodedata
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from functools import lru_cache


YUSHANG_STORY_WINDOW = timedelta(hours=72)
_YUSHANG_CN_TZ = timezone(timedelta(hours=8))
_YUSHANG_WIRES = (
    "财联社", "证券时报", "上海证券报", "中国证券报", "证券日报", "中新经纬", "新华财经", "新华社",
    "界面新闻", "第一财经", "每日经济新闻", "澎湃新闻", "路透社", "彭博社", "reuters", "bloomberg", "快讯",
)
_YUSHANG_WIRE_LINE = re.compile(
    rf"^(?:{'|'.join(_YUSHANG_WIRES)})\s*\d{{1,2}}月\d{{1,2}}日(?:电|讯)\s*[:：,，]?\s*"
)
_YUSHANG_ACTIONS = {
    "回购": r"(?:股份回购|股票回购|回购|\b(?:buybacks?|repurchases?)\b)",
    "增持": r"增持", "减持": r"减持", "收购": r"(?:收购|并购|\bacquir(?:e[sd]?|ing)\b)", "出售": r"出售",
    "分红": r"(?:分红|派息)", "发行": r"发行", "定增": r"(?:定向增发|定增)", "签约": r"(?:签署|签订|签约)",
    "新品": r"(?:推出新品|发布新品|推出|\blaunch(?:es|ed)?\b)",
    "质押": r"质押", "解除质押": r"解除质押", "担保": r"担保",
    "违约": r"违约", "立案": r"立案", "处罚": r"处罚", "上市": r"上市", "退市": r"退市",
    "增收": r"(?:营收增长|收入增长)", "减收": r"(?:营收下降|收入下降)", "预亏": r"预亏", "预盈": r"预盈",
    "降息": r"(?:降息|rate cuts?)", "加息": r"(?:加息|rate hikes?)",
    "上涨": r"(?:涨停|收涨|上涨|涨超|拉升|走强)", "下跌": r"(?:跌停|收跌|下跌|跌超|走低)",
    "披露": r"(?:提交监管文件|提交(?=\s*(?:sec|form|\d+[-—]))|\bfiles?\s+(?=form\b))",
}
_YUSHANG_ACTION_RE = re.compile("|".join(
    f"(?P<a{yushang_index}>{yushang_pattern})"
    for yushang_index, yushang_pattern in enumerate(_YUSHANG_ACTIONS.values())
))
_YUSHANG_ACTION_NAMES = {f"a{yushang_index}": yushang_name
                         for yushang_index, yushang_name in enumerate(_YUSHANG_ACTIONS)}
# Preserve distinctions such as confirmed vs proposed, upper bounds, and negation.
_YUSHANG_QUALIFIERS = {
    "plan": r"拟|计划|打算|考虑|将于|\bplan(?:s|ned)?\b|\bto\b",
    "done": r"已完成|完成|已实施|实施完毕|\bcomplet(?:ed|es)\b",
    "progress": r"进行中|实施中|进展|累计|截至",
    "halt": r"撤回|取消|终止|暂停|停止|搁置|否认|不再|放弃|\b(?:cancels?|terminated?|denies)\b",
    "negative": r"(?:未(?:能|完成|实施|获|批准|达成|披露|签署|决定)|尚未|暂未|并未|没有|\bnot\b|\bwithout\b)",
    "upper": r"不超过|至多|最高|上限|\bup to\b", "lower": r"不低于|至少|最低|下限|\bat least\b",
    "approx": r"约(?=\s*[+\-]?\d)|近(?=\s*\d)|大约|\b(?:about|approximately)\b",
}
_YUSHANG_MARKET = re.compile(r"涨停|跌停|收涨|收跌|涨超|跌超|上涨|下跌|早盘|午后|尾盘|盘中|开盘|收盘|走强|走低|拉升|\b(?:closes?|opens?|surges?|slumps?)\b")
_YUSHANG_FILING = re.compile(r"提交|备案|申报|\b(?:sec|form|filing|10-[kq]|8-k|nport-p|424b2)\b")
_YUSHANG_CODE = re.compile(r"(?<![0-9a-z])(?:(?P<us>\$[a-z]{1,5})|(?P<front>sh|sz|bj|hk)[.: ]?(?P<local>\d{4,6})|(?P<num>\d{4,6})[.](?P<end>sh|sz|bj|hk))(?![0-9a-z])")
_YUSHANG_NUMBER = re.compile(
    r"(?<![\d.,])(?P<currency>人民币|港币|港元|美元|rmb|cny|hkd|usd|[$¥])?\s*"
    r"(?P<number>[+\-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)"
    r"(?:\s*(?P<scale>[万亿])?(?P<unit>个百分点|基点|bp\b|bps\b|港元|港币|美元|人民币|元|股|手|吨|%|年|月|日|季|倍|家|次|期|号|版|台|人|起))?"
    r"(?P<unscaled>[万亿])?"
)
_YUSHANG_PUNCT = re.compile(r"[\s,:;!?。！？；、()\[\]【】《》\"“”]+")
_YUSHANG_HAN_GAP = re.compile(r"(?<=[\u3400-\u9fff]) (?=[\u3400-\u9fff])")
_YUSHANG_LEXICAL = re.compile(r"[\u3400-\u9fff]+|[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*", re.I)
_YUSHANG_TEMPLATE = re.compile(r"股份有限公司|有限责任公司|有限公司|公告称|新闻快讯|发布公告|投资者关系|最新消息|据报道|股东大会|董事会|报告书|关于|公告|报告|最新|新闻|消息|\b(?:latest|news|report|announces?|update|company|the|and|to|inc|ltd)\b")
_YUSHANG_SUBJECT_WRAP = re.compile(r"(?:股份有限公司|有限责任公司|有限公司|发布公告|公告称|公告|宣布|表示|拟以|计划以|将以|拟|计划|打算|已|斥资|耗资|\bannounces?\b|\bplans? to\b|\bto\b) *$")
_YUSHANG_SUBJECT_WITHOUT_ENTITY = re.compile(r"^(?:公司|该公司|该集团|本公司|其|控股股东|股东|董事会|某公司|某企业|一家?公司|机构|本集团|最新|快讯|上市公司|the company|company|it)$")
_YUSHANG_PREFIX_ACTOR = re.compile(r"^(?:拟|计划|已|将|被|获|回应|称|宣布|否认|收购|回购|增持|减持|发布|启动|遭|任命|起诉|完成|斥资|耗资|以|收到|签署|推出|下调|上调|股价)")
_YUSHANG_BUYBACK_FILLER = re.compile(r"拟|计划|打算|斥资|耗资|金额为|金额|公司股份|公司股票|自家股票|自家股份|股票|股份|^以|^达")


def _yushang_text(yushang_value: str) -> str:
    return unicodedata.normalize("NFKC", yushang_value).casefold().strip()


def _yushang_plain(yushang_value: str) -> str:
    # Leave signs, decimals, slash-separated dates and Latin word boundaries intact.
    return _YUSHANG_HAN_GAP.sub("", _YUSHANG_PUNCT.sub(" ", yushang_value).strip())


def _yushang_strip_prefix(yushang_title: str, yushang_source: str) -> str:
    yushang_source = _yushang_text(yushang_source)
    # No generic ^.*: removal: "宁德时代：..." is a subject, not a source tag.
    yushang_labels = tuple(dict.fromkeys((*_YUSHANG_WIRES, yushang_source)))
    yushang_original = yushang_title
    for _ in range(2):
        yushang_tail = _YUSHANG_WIRE_LINE.sub("", yushang_title, count=1)
        if yushang_tail == yushang_title:
            for yushang_label in sorted(filter(None, yushang_labels), key=len, reverse=True):
                for yushang_prefix in (f"[{yushang_label}]", f"【{yushang_label}】", yushang_label):
                    if not yushang_title.startswith(yushang_prefix):
                        continue
                    yushang_rest = yushang_title[len(yushang_prefix):].lstrip()
                    if yushang_prefix == yushang_label and not yushang_rest.startswith((":", "|")):
                        continue
                    yushang_tail = yushang_rest.lstrip(":| ")
                    # Configured source labels may be names of the story's actor
                    # (e.g. a company IR feed), not a known publisher. Require
                    # explicit brackets for those, or clear text before an action.
                    if yushang_prefix == yushang_label and yushang_label not in _YUSHANG_WIRES:
                        yushang_action = _YUSHANG_ACTION_RE.search(yushang_tail)
                        if yushang_action is None or not _yushang_tokens(yushang_tail[:yushang_action.start()]):
                            yushang_tail = yushang_title
                            continue
                    break
                if yushang_tail != yushang_title:
                    break
        if not yushang_tail or yushang_tail == yushang_title:
            break
        # A named media outlet can be the actor in the headline itself.
        if _YUSHANG_PREFIX_ACTOR.match(yushang_tail) or _YUSHANG_ACTION_RE.match(yushang_tail):
            return yushang_original
        yushang_title = yushang_tail
    return yushang_title


def _yushang_features(yushang_title: str) -> tuple[tuple[str, ...], tuple]:
    yushang_codes, yushang_numbers = set(), []
    for yushang_code in _YUSHANG_CODE.finditer(yushang_title):
        if yushang_code["us"]:
            yushang_codes.add(yushang_code["us"])
        else:
            yushang_market = yushang_code["front"] or yushang_code["end"]
            yushang_value = yushang_code["local"] or yushang_code["num"]
            yushang_codes.add(f"{yushang_value.zfill(5) if yushang_market == 'hk' else yushang_value}.{yushang_market}")
    yushang_no_codes = _YUSHANG_CODE.sub(" ", yushang_title)
    for yushang_match in _YUSHANG_NUMBER.finditer(yushang_no_codes):
        yushang_scale = yushang_match["scale"] or yushang_match["unscaled"]
        yushang_head, yushang_unit = yushang_match["currency"], yushang_match["unit"]
        yushang_unit_map = {"人民币": "cny", "元": "cny", "rmb": "cny", "¥": "cny", "美元": "usd",
                            "$": "usd", "港元": "hkd", "港币": "hkd", "基点": "bp", "bps": "bp"}
        yushang_value = Decimal(yushang_match["number"].replace(",", "").replace("−", "-"))
        # Shift the decimal exponent exactly; Decimal multiplication rounds long inputs.
        if yushang_scale:
            yushang_parts = yushang_value.as_tuple()
            yushang_value = Decimal((yushang_parts.sign, yushang_parts.digits,
                                     yushang_parts.exponent + (4 if yushang_scale == "万" else 8)))
        yushang_head = yushang_unit_map.get(yushang_head, yushang_head)
        yushang_unit = yushang_unit_map.get(yushang_unit, yushang_unit)
        if yushang_head and yushang_unit and yushang_head != yushang_unit:
            yushang_unit = f"{yushang_head}/{yushang_unit}"
        yushang_numbers.append((yushang_value, yushang_unit or yushang_head or ""))
    return tuple(sorted(yushang_codes)), tuple(yushang_numbers)


def _yushang_tokens(yushang_value: str) -> frozenset[str]:
    # Archive's template-first CJK bigrams/Latin words; no hashed buckets or model.
    yushang_tokens = set()
    for yushang_word in _YUSHANG_LEXICAL.findall(_YUSHANG_TEMPLATE.sub(" ", yushang_value)):
        if "\u3400" <= yushang_word[0] <= "\u9fff":
            yushang_tokens.update(yushang_word[yushang_i:yushang_i + 2] for yushang_i in range(len(yushang_word) - 1))
        elif len(yushang_word) >= 2:
            yushang_tokens.add(yushang_word)
    return frozenset(yushang_tokens)


@dataclasses.dataclass(frozen=True)
class YushangStoryProfile:
    yushang_exact: str | None
    yushang_rewrite: str | None
    yushang_codes: tuple[str, ...]
    yushang_numbers: tuple
    yushang_qualifiers: tuple[str, ...]
    yushang_actions: tuple[str, ...]
    yushang_subject: str
    yushang_routine: str | None


@lru_cache(maxsize=2048)
def yushang_story_profile(yushang_title: str, yushang_source: str) -> YushangStoryProfile:
    yushang_title = _yushang_strip_prefix(_yushang_text(yushang_title), yushang_source)
    yushang_codes, yushang_numbers = _yushang_features(yushang_title)
    yushang_qualifiers = tuple(yushang_kind for yushang_kind, yushang_pattern in _YUSHANG_QUALIFIERS.items()
                              if re.search(yushang_pattern, yushang_title))
    yushang_matches = list(_YUSHANG_ACTION_RE.finditer(yushang_title))
    yushang_actions = tuple(_YUSHANG_ACTION_NAMES[yushang_match.lastgroup] for yushang_match in yushang_matches)
    yushang_subject, yushang_rewrite = "", None
    yushang_routine = "market" if _YUSHANG_MARKET.search(yushang_title) else (
        "filing" if _YUSHANG_FILING.search(yushang_title) else None)
    if yushang_matches:
        yushang_action = yushang_matches[0]
        yushang_before = _YUSHANG_CODE.sub(" ", yushang_title[:yushang_action.start()])
        yushang_before = _YUSHANG_NUMBER.sub(" ", yushang_before)
        yushang_subject = _yushang_plain(yushang_before)
        # Unwrap stage words then legal suffixes at the end, not arbitrary
        # single characters (e.g. 达 in a name or 与 inside a company name).
        while yushang_subject != (yushang_unwrapped := _YUSHANG_SUBJECT_WRAP.sub("", yushang_subject).strip()):
            yushang_subject = yushang_unwrapped
        if (_YUSHANG_SUBJECT_WITHOUT_ENTITY.fullmatch(yushang_subject) or not _yushang_tokens(yushang_subject)
                or "、" in yushang_before
                or re.search(r"\s", yushang_subject) and re.search(r"[\u3400-\u9fff]", yushang_subject)):
            yushang_subject = ""
        # Only this family has a vetted rewrite grammar: one monetary amount,
        # one named actor, optional known headline filler. Preserve other text.
        if (yushang_actions == ("回购",) and yushang_subject and len(yushang_numbers) == 1
                and yushang_numbers[0][1] in {"cny", "usd", "hkd"} and not yushang_routine
                and not (set(yushang_qualifiers) - {"plan", "done"})):
            yushang_after = _YUSHANG_CODE.sub(" ", yushang_title[yushang_action.end():])
            yushang_core = _yushang_plain(_YUSHANG_NUMBER.sub(" ", yushang_after))
            yushang_core = _yushang_plain(_YUSHANG_BUYBACK_FILLER.sub("", yushang_core))
            yushang_rewrite = f"{yushang_subject}\x1f回购\x1f{yushang_core}"
        elif (yushang_actions == ("签约",) and yushang_subject and not yushang_routine
              and not (set(yushang_qualifiers) - {"plan", "done"})):
            # For sign/execute aliases, only change the verb. Do not drop the
            # counterparty, object, amount, stages or punctuation around numbers.
            yushang_before = _yushang_plain(yushang_title[:yushang_action.start()])
            yushang_after = _yushang_plain(yushang_title[yushang_action.end():])
            if len(_yushang_tokens(yushang_after)) >= 3:
                yushang_rewrite = f"{yushang_before}\x1f签约\x1f{yushang_after}"
    yushang_exact = _yushang_plain(yushang_title)
    yushang_n_tokens = len(_yushang_tokens(yushang_title))
    if ((yushang_actions and not (yushang_subject or yushang_codes))
            or (yushang_n_tokens < 5 and not (yushang_n_tokens >= 3 and (yushang_subject or yushang_codes)))):
        yushang_exact = None
    return YushangStoryProfile(yushang_exact, yushang_rewrite, yushang_codes, yushang_numbers,
                               yushang_qualifiers, yushang_actions, yushang_subject, yushang_routine)


def yushang_story_time(yushang_value: str) -> datetime:
    return datetime.fromisoformat(yushang_value.replace("Z", "+00:00"))


def _yushang_cn_day(yushang_time: datetime):
    try:
        return yushang_time.astimezone(_YUSHANG_CN_TZ).date()
    except OverflowError:
        # ISO datetimes at the extreme end of year 9999 cannot express +08:00.
        return yushang_time.date()


def yushang_story_match(yushang_left: YushangStoryProfile, yushang_left_time: datetime,
                        yushang_right: YushangStoryProfile, yushang_right_time: datetime) -> int:
    """0: incompatible, 1: vetted rewrite, 2: strong headline equality."""
    yushang_gap = abs(yushang_left_time - yushang_right_time)
    if (yushang_gap > YUSHANG_STORY_WINDOW or yushang_left.yushang_actions != yushang_right.yushang_actions
            or yushang_left.yushang_qualifiers != yushang_right.yushang_qualifiers
            or yushang_left.yushang_numbers != yushang_right.yushang_numbers
            or yushang_left.yushang_routine != yushang_right.yushang_routine
            or yushang_left.yushang_codes and yushang_right.yushang_codes
            and yushang_left.yushang_codes != yushang_right.yushang_codes
            or yushang_left.yushang_subject and yushang_right.yushang_subject
            and yushang_left.yushang_subject != yushang_right.yushang_subject):
        return 0
    if yushang_left.yushang_routine:
        yushang_hours = 2 if yushang_left.yushang_routine == "market" else 6
        if yushang_gap > timedelta(hours=yushang_hours) or _yushang_cn_day(yushang_left_time) != _yushang_cn_day(yushang_right_time):
            return 0
    elif not (yushang_left.yushang_actions and yushang_left.yushang_subject and yushang_right.yushang_subject
              and yushang_left.yushang_numbers) and yushang_gap > timedelta(hours=24):
        return 0
    if yushang_left.yushang_exact and yushang_left.yushang_exact == yushang_right.yushang_exact:
        return 2
    if yushang_left.yushang_rewrite and yushang_left.yushang_rewrite == yushang_right.yushang_rewrite:
        return 1
    return 0

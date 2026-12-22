"""On-demand mainland A-share event lists. No I/O on import; local use only."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
import re

import yushang_markets as yushang_market

_YUSHANG_BOOTSTRAP = "https://quote.eastmoney.com/ztb/newstatic/build/detail.js"
_YUSHANG_TOPICS = {
    "zt": "https://push2ex.eastmoney.com/getTopicZTPool",
    "zb": "https://push2ex.eastmoney.com/getTopicZBPool",
    "dt": "https://push2ex.eastmoney.com/getTopicDTPool",
}
_YUSHANG_DC = "https://datacenter-web.eastmoney.com/api/data/v1/get"
_YUSHANG_PATHS = {
    "/v1/astock/zt": "zt", "/v1/astock/zb": "zb", "/v1/astock/ladder": "zt", "/v1/astock/lhb": "lhb",
}
# Published, anonymous web-client parameters only. Do not use account/session data,
# special headers, a mirror, or a previously embedded value if this bootstrap changes.
_YUSHANG_PUBLIC_CONFIG = re.compile(
    r'\bvar\s+\w+\s*=\s*"([0-9a-f]{32})"\s*,\s*\w+\s*=\s*"(wz\.ztzt)"\s*,\s*\w+\s*=\s*\{ztgc:\{url:"getTopicZTPool"'
)
_YUSHANG_DC_COLUMNS = (
    "TRADE_DATE,SECURITY_CODE,SECURITY_NAME_ABBR,SECUCODE,MARKET,TRADE_MARKET,"
    "CLOSE_PRICE,CHANGE_RATE,BILLBOARD_NET_AMT,BILLBOARD_BUY_AMT,BILLBOARD_SELL_AMT,EXPLANATION,TRADE_ID"
)
_YUSHANG_TOPIC_SIZE = 200
_YUSHANG_LHB_SIZE = 100
_YUSHANG_MAX_PAGES = 3
_YUSHANG_OPEN = time(9, 30)
_YUSHANG_CLOSE = time(15)


def _yushang_civil_date(yushang_value, *, yushang_compact=False, yushang_midnight=False) -> date | None:
    if yushang_compact and type(yushang_value) is int:
        yushang_value = str(yushang_value)
    if not isinstance(yushang_value, str):
        return None
    if yushang_compact:
        if not re.fullmatch(r"[0-9]{8}", yushang_value):
            return None
        yushang_value = f"{yushang_value[:4]}-{yushang_value[4:6]}-{yushang_value[6:]}"
    if yushang_midnight and yushang_value.endswith(" 00:00:00"):
        yushang_value = yushang_value[:10] if len(yushang_value) == 19 else ""
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", yushang_value):
        return None
    try:
        return date.fromisoformat(yushang_value)
    except ValueError:
        return None


def _yushang_int(yushang_value, yushang_min=0):
    # No bools, non-integers or infinities. Bounded strings avoid extrapolating malformed numbers.
    if isinstance(yushang_value, str) and re.fullmatch(r"[0-9]{1,16}", yushang_value):
        yushang_value = int(yushang_value)
    return yushang_value if type(yushang_value) is int and yushang_value >= yushang_min else None


def _yushang_hhmmss(yushang_value):
    yushang_packed = _yushang_int(yushang_value, 1)
    if (yushang_packed is None or yushang_packed > 235959 or yushang_packed % 100 >= 60 or
        yushang_packed // 100 % 100 >= 60):
        return None
    return f"{yushang_packed:06d}"


def _yushang_scaled(yushang_value, yushang_divisor=1, *, yushang_min=None, yushang_strict=False):
    yushang_num = yushang_market._yushang_number(yushang_value)
    if yushang_num is None or (yushang_min is not None and (
        yushang_num < yushang_min or (yushang_strict and yushang_num == yushang_min)
    )):
        return None
    return round(yushang_num / yushang_divisor, 8 if yushang_divisor == 100_000_000 else 4)


def _yushang_record(yushang_row, yushang_kind):
    if not isinstance(yushang_row, dict):
        return None
    yushang_is_lhb = yushang_kind == "lhb"
    yushang_code = yushang_row.get("SECURITY_CODE" if yushang_is_lhb else "c")
    yushang_name = yushang_market._yushang_text(yushang_row.get("SECURITY_NAME_ABBR" if yushang_is_lhb else "n"), 60)
    if not isinstance(yushang_code, str) or not re.fullmatch(r"[0-9]{6}", yushang_code) or not yushang_name:
        return None
    yushang_exchange = yushang_market._yushang_equity_market(yushang_code)
    if yushang_exchange is None:
        return None
    yushang_reason = None
    if yushang_is_lhb:
        yushang_board = yushang_row.get("MARKET")
        if yushang_board and yushang_board != yushang_exchange.upper():
            return None
        yushang_secucode = yushang_row.get("SECUCODE")
        if yushang_secucode and yushang_secucode != f"{yushang_code}.{yushang_exchange.upper()}":
            return None
        yushang_reason = yushang_market._yushang_text(yushang_row.get("EXPLANATION"), 400)
    yushang_price = _yushang_scaled(yushang_row.get("CLOSE_PRICE" if yushang_is_lhb else "p"),
                                    1 if yushang_is_lhb else 1000, yushang_min=0, yushang_strict=True)
    yushang_row_out = {
        "code": yushang_code, "name": yushang_name, "market": yushang_exchange, "price": yushang_price,
        "pct": _yushang_scaled(yushang_row.get("CHANGE_RATE" if yushang_is_lhb else "zdp")),
        "hybk": None if yushang_is_lhb else yushang_market._yushang_text(yushang_row.get("hybk"), 100),
        "reason": yushang_reason,
        "lbc": _yushang_int(yushang_row.get("lbc"), 1) if yushang_kind == "zt" else None,
        "zbc": None if yushang_is_lhb else _yushang_int(yushang_row.get("zbc")),
        "fund": _yushang_scaled(yushang_row.get("fund"), 100_000_000, yushang_min=0) if yushang_kind == "zt" else None,
        "fbt": None if yushang_is_lhb else _yushang_hhmmss(yushang_row.get("fbt")),
    }
    if yushang_kind == "zt":
        yushang_row_out["lbt"] = _yushang_hhmmss(yushang_row.get("lbt"))
    elif yushang_kind == "zb":
        yushang_row_out["limit_price"] = _yushang_scaled(yushang_row.get("ztp"), 1000, yushang_min=0, yushang_strict=True)
    else:
        yushang_row_out.update(
            close=yushang_price, trade_id=_yushang_int(yushang_row.get("TRADE_ID"), 1),
            net_amt=_yushang_scaled(yushang_row.get("BILLBOARD_NET_AMT"), 100_000_000),
            buy_amt=_yushang_scaled(yushang_row.get("BILLBOARD_BUY_AMT"), 100_000_000, yushang_min=0),
            sell_amt=_yushang_scaled(yushang_row.get("BILLBOARD_SELL_AMT"), 100_000_000, yushang_min=0),
        )
    return yushang_row_out


class YushangPoolConflict(RuntimeError):
    """A positive contradiction, rather than an unavailable or incomplete feed."""


def _yushang_close_record(yushang_row, yushang_kind):
    if not isinstance(yushang_row, dict):
        return None
    yushang_code = yushang_row.get("c")
    yushang_name = yushang_market._yushang_plain_market_name(yushang_row.get("n"))
    if not isinstance(yushang_code, str) or not re.fullmatch(r"[0-9]{6}", yushang_code) or not yushang_name:
        return None
    yushang_exchange = yushang_market._yushang_equity_market(yushang_code)
    yushang_market_id = {"sh": 1, "sz": 0}.get(yushang_exchange)
    if (not yushang_exchange or ("m" in yushang_row and yushang_market_id is not None
                                and _yushang_int(yushang_row["m"]) != yushang_market_id)):
        return None
    yushang_price = _yushang_int(yushang_row.get("p"), 1)
    yushang_pct = yushang_market._yushang_number(yushang_row.get("zdp"))
    if yushang_price is None or yushang_pct is None or not -100 <= yushang_pct <= 1e6:
        return None
    yushang_fact = None
    if yushang_kind == "zt":
        yushang_fact = _yushang_int(yushang_row.get("lbc"), 1)
        if yushang_fact is None or yushang_fact > 2**31 - 1 or yushang_pct <= 0:
            return None
    elif yushang_kind == "dt":
        # The same public app uses days=连续跌停, not zttj, lbc, or market decliners.
        yushang_fact = _yushang_int(yushang_row.get("days"), 1)
        if yushang_fact is None or yushang_fact > 2**31 - 1 or yushang_pct >= 0:
            return None
    elif yushang_kind == "zb":
        yushang_limit = _yushang_int(yushang_row.get("ztp"), 1)
        if yushang_limit is not None and yushang_price >= yushang_limit:
            raise YushangPoolConflict('failed seal conflicts with limit price')
        if _yushang_int(yushang_row.get("zbc"), 1) is None or yushang_limit is None:
            return None
    return {"code": yushang_code, "name": yushang_name, "streak": yushang_fact}


def _yushang_bootstrap(yushang_deadline):
    def yushang_load():
        try:
            yushang_js = yushang_market._yushang_transfer(_YUSHANG_BOOTSTRAP, yushang_deadline).decode("utf-8")
        except UnicodeError as yushang_exc:
            raise RuntimeError("astock public web configuration encoding changed") from yushang_exc
        yushang_matches = _YUSHANG_PUBLIC_CONFIG.findall(yushang_js)
        if len(yushang_matches) != 1:
            raise RuntimeError("astock public web configuration unavailable")
        yushang_dt_supported = bool(re.search(r'\bdtgc:\{url:"getTopicDTPool",params:\{[^}]*?sort:"fund:asc"', yushang_js))
        return (*yushang_matches[0], yushang_dt_supported)

    return yushang_market._yushang_cached(("astock-public-config",), 6 * 3600, yushang_deadline, yushang_load)


def _yushang_get_topic(yushang_kind, yushang_on, yushang_page, yushang_deadline, *, yushang_close=False):
    yushang_ut, yushang_dpt, yushang_dt_supported = _yushang_bootstrap(yushang_deadline)
    if yushang_kind == "dt" and not yushang_dt_supported:
        raise RuntimeError("astock public web configuration does not advertise the down-limit pool")
    yushang_uri = yushang_market._yushang_url(_YUSHANG_TOPICS[yushang_kind], {
        "ut": yushang_ut, "dpt": yushang_dpt, "Pageindex": yushang_page, "pagesize": _YUSHANG_TOPIC_SIZE,
        "sort": "fund:asc" if yushang_kind == "dt" else "fbt:asc", "date": yushang_on.isoformat().replace("-", ""),
    })
    yushang_wire = yushang_market._yushang_json(yushang_uri, yushang_deadline)
    yushang_meta = yushang_wire.get("data")
    if type(yushang_wire.get("rc")) is not int or yushang_wire["rc"] != 0 or not isinstance(yushang_meta, dict):
        raise RuntimeError("astock topic upstream unavailable")
    yushang_rows = yushang_meta.get("pool")
    yushang_total = _yushang_int(yushang_meta.get("tc"))
    yushang_day = _yushang_civil_date(yushang_meta.get("qdate"), yushang_compact=True)
    if yushang_day is None or yushang_total is None or not isinstance(yushang_rows, list) or len(yushang_rows) > yushang_total:
        raise RuntimeError("astock topic date, total or rows cannot be verified")
    if yushang_close and any(yushang_node.get("partial", False) is not False for yushang_node in (yushang_wire, yushang_meta)):
        raise RuntimeError("astock topic upstream marked an incomplete pool")
    return yushang_day, yushang_total, yushang_rows


def _yushang_close_topic(yushang_kind: str, yushang_on: date, yushang_deadline: float) -> list[dict]:
    """Accept a complete, same-date provider pool without borrowing a real-time cache entry."""
    def yushang_load():
        yushang_members = {}
        yushang_expected_total = None
        for yushang_page in range(_YUSHANG_MAX_PAGES):
            yushang_market._yushang_remaining(yushang_deadline)
            yushang_day, yushang_total, yushang_rows = _yushang_get_topic(
                yushang_kind, yushang_on, yushang_page, yushang_deadline, yushang_close=True)
            if yushang_expected_total is None:
                yushang_expected_total = yushang_total
            if (yushang_day != yushang_on or yushang_total != yushang_expected_total
                    or yushang_total > _YUSHANG_TOPIC_SIZE * _YUSHANG_MAX_PAGES
                    or len(yushang_rows) != min(_YUSHANG_TOPIC_SIZE, yushang_total - len(yushang_members))):
                raise RuntimeError("astock close pool date, count or coverage mismatch")
            for yushang_raw in yushang_rows:
                yushang_row = _yushang_close_record(yushang_raw, yushang_kind)
                if not yushang_row or yushang_row["code"] in yushang_members:
                    raise RuntimeError("astock close pool has an invalid, contradictory or duplicate record")
                yushang_members[yushang_row["code"]] = yushang_row
            if len(yushang_members) == yushang_total:
                return list(yushang_members.values())
        raise RuntimeError("astock close pool is incomplete")

    return yushang_market._yushang_cached(("astock-close", yushang_kind, yushang_on), 75.0,
                                         yushang_deadline, yushang_load)


def _yushang_dc_result(yushang_on, yushang_page, yushang_deadline, *, yushang_find_latest=False):
    yushang_op = "<=" if yushang_find_latest else "="
    yushang_uri = yushang_market._yushang_url(_YUSHANG_DC, {
        "reportName": "RPT_DAILYBILLBOARD_DETAILS", "columns": _YUSHANG_DC_COLUMNS,
        "pageNumber": yushang_page + 1, "pageSize": 1 if yushang_find_latest else _YUSHANG_LHB_SIZE,
        "filter": f"(TRADE_DATE{yushang_op}'{yushang_on.isoformat()}')",
        "sortColumns": "TRADE_DATE,BILLBOARD_NET_AMT,SECURITY_CODE,TRADE_ID",
        "sortTypes": "-1,-1,1,1",
    })
    yushang_wire = yushang_market._yushang_json(yushang_uri, yushang_deadline)
    yushang_result = yushang_wire.get("result")
    if yushang_wire.get("success") is not True or type(yushang_wire.get("code")) is not int or yushang_wire["code"] != 0 or not isinstance(yushang_result, dict):
        # E.g. code 9201, result:null on a Sunday is not a dated empty disclosure list.
        raise RuntimeError("astock billboard upstream unavailable or date not disclosed")
    yushang_rows = yushang_result.get("data")
    yushang_total = _yushang_int(yushang_result.get("count"), 1)
    if (yushang_total is None or not isinstance(yushang_rows, list) or not yushang_rows or
        len(yushang_rows) > min(yushang_total, 1 if yushang_find_latest else _YUSHANG_LHB_SIZE)):
        raise RuntimeError("astock billboard total or rows cannot be verified")
    yushang_dates = {_yushang_civil_date(yushang_row.get("TRADE_DATE"), yushang_midnight=True)
                     if isinstance(yushang_row, dict) else None for yushang_row in yushang_rows}
    if len(yushang_dates) != 1 or None in yushang_dates:
        raise RuntimeError("astock billboard response mixes or omits trade dates")
    yushang_day = yushang_dates.pop()
    if (yushang_day.weekday() >= 5 or (yushang_find_latest and yushang_day > yushang_on) or
        (not yushang_find_latest and yushang_day != yushang_on)):
        raise RuntimeError("astock billboard trade date mismatch")
    return yushang_day, yushang_total, yushang_rows


def _yushang_topic_first(yushang_kind, yushang_target, yushang_default, yushang_local, yushang_deadline):
    yushang_candidate = yushang_target
    for _yushang_try in range(3):
        yushang_first = _yushang_get_topic(yushang_kind, yushang_candidate, 0, yushang_deadline)
        yushang_day = yushang_first[0]
        if yushang_day != yushang_candidate:
            # qdate is a *latest* session marker even for some historical requests.
            # An automatic fallback may choose it, but then obtains the exact date again.
            if not yushang_default or yushang_day > yushang_candidate:
                raise RuntimeError("astock topic requested date cannot be verified")
            yushang_candidate = yushang_day
            continue
        if yushang_day.weekday() >= 5 or (
            yushang_day == yushang_local.date() and yushang_local.time() < _YUSHANG_OPEN
        ):
            if not yushang_default:
                raise RuntimeError("astock topic has no verified trading-session snapshot")
            yushang_candidate -= timedelta(days=1)
            while yushang_candidate.weekday() >= 5:
                yushang_candidate -= timedelta(days=1)
            continue
        return yushang_first
    raise RuntimeError("astock topic latest verified trade date unavailable")


def _yushang_sort_key(yushang_row, yushang_field):
    yushang_value = yushang_row[yushang_field]
    return (yushang_value is None, -yushang_value if yushang_value is not None else 0)


def _yushang_collect(yushang_kind, yushang_first, yushang_page_get, yushang_size):
    yushang_day, yushang_total, yushang_rows = yushang_first
    yushang_out = []
    yushang_seen = set()
    yushang_raw_count = 0
    yushang_fetched = yushang_market._yushang_now()
    for yushang_page in range(_YUSHANG_MAX_PAGES):
        if yushang_page:
            try:
                yushang_page_day, yushang_page_total, yushang_rows = yushang_page_get(yushang_day, yushang_page)
            except RuntimeError:
                break  # A verified earlier page remains useful, but is not a complete result.
            if yushang_page_day != yushang_day or yushang_page_total != yushang_total:
                break
        if len(yushang_rows) > min(yushang_size, yushang_total - yushang_raw_count):
            if yushang_page == 0:
                raise RuntimeError("astock first page contradicts source pagination")
            break
        yushang_raw_count += len(yushang_rows)
        yushang_unique = 0
        for yushang_row in yushang_rows:
            yushang_clean = _yushang_record(yushang_row, yushang_kind)
            if yushang_clean is None:
                continue
            # LHB can include different disclosures for the same security. Never sum them.
            if yushang_kind == "lhb":
                yushang_id = yushang_clean["trade_id"]
                yushang_key = (yushang_clean["code"], yushang_id) if yushang_id else (
                    yushang_clean["code"], yushang_clean["reason"], yushang_clean["net_amt"],
                    yushang_clean["buy_amt"], yushang_clean["sell_amt"],
                )
            else:
                yushang_key = yushang_clean["code"]
            if yushang_key not in yushang_seen:
                yushang_seen.add(yushang_key)
                yushang_out.append(yushang_clean)
                yushang_unique += 1
        if yushang_page == 0 and yushang_total and yushang_unique == 0:
            raise RuntimeError("astock source has no valid first-page records")
        if yushang_unique:
            yushang_fetched = yushang_market._yushang_now()
        if yushang_raw_count == yushang_total or len(yushang_rows) < yushang_size or yushang_unique == 0:
            break
    if yushang_kind == "zt":
        yushang_out.sort(key=lambda yushang_row: (
            _yushang_sort_key(yushang_row, "lbc"), _yushang_sort_key(yushang_row, "fund"),
            yushang_row["fbt"] or "~", yushang_row["code"],
        ))
    else:
        yushang_sort = "net_amt" if yushang_kind == "lhb" else "pct"
        yushang_out.sort(key=lambda yushang_row: (_yushang_sort_key(yushang_row, yushang_sort), yushang_row["code"]))
    return {
        "pool": yushang_out, "total": yushang_total, "trade_date": yushang_day.isoformat(),
        "updated_at": yushang_market._yushang_iso(yushang_fetched),
        "partial": len(yushang_out) != yushang_total,
        "markets": sorted({yushang_row["market"] for yushang_row in yushang_out}),
    }


def _yushang_session(yushang_now: datetime):
    yushang_clock = yushang_now.time()
    if yushang_now.weekday() >= 5:
        return None
    if _YUSHANG_OPEN <= yushang_clock < time(11, 30):
        return "am"
    if time(13) <= yushang_clock < _YUSHANG_CLOSE:
        return "pm"
    return None


def yushang_astock_request(path, query, yushang_deadline) -> dict:
    """Exact GET dispatcher. `query` is the raw URL query; deadline is monotonic."""
    if not isinstance(path, str) or path not in _YUSHANG_PATHS:
        raise ValueError("unsupported astock path")
    yushang_kind = _YUSHANG_PATHS[path]
    yushang_params = yushang_market._yushang_params(query, {"date"})
    yushang_cn = yushang_market._YUSHANG_CN
    yushang_local = yushang_market._yushang_now().astimezone(yushang_cn)
    yushang_today = yushang_local.date()
    yushang_default = "date" not in yushang_params
    yushang_target = yushang_today if yushang_default else _yushang_civil_date(yushang_params["date"])
    if yushang_target is None or yushang_target > yushang_today:
        raise ValueError("date must be YYYY-MM-DD and not in the future (Asia/Shanghai)")
    if yushang_kind == "lhb" and yushang_default and yushang_local.time() < _YUSHANG_CLOSE:
        yushang_target -= timedelta(days=1)

    def yushang_load():
        if yushang_kind == "lhb":
            yushang_on = yushang_target
            if yushang_default:
                yushang_on, _, _ = _yushang_dc_result(yushang_on, 0, yushang_deadline, yushang_find_latest=True)
            yushang_first = _yushang_dc_result(yushang_on, 0, yushang_deadline)
            yushang_out = _yushang_collect(yushang_kind, yushang_first,
                                          lambda yushang_d, yushang_p: _yushang_dc_result(yushang_d, yushang_p, yushang_deadline),
                                          _YUSHANG_LHB_SIZE)
            yushang_out.update(source="eastmoney_daily_billboard", scope="sh_sz_bj_a_share_disclosures", total_kind="disclosures")
        else:
            yushang_first = _yushang_topic_first(yushang_kind, yushang_target, yushang_default, yushang_local, yushang_deadline)
            yushang_out = _yushang_collect(yushang_kind, yushang_first,
                                          lambda yushang_d, yushang_p: _yushang_get_topic(yushang_kind, yushang_d, yushang_p, yushang_deadline),
                                          _YUSHANG_TOPIC_SIZE)
            yushang_out.update(source=f"eastmoney_{yushang_kind}_pool", scope="eastmoney_ztb_topic_sample", total_kind="stocks")
            if yushang_kind == "zt":
                yushang_groups: dict[int, list] = {}
                for yushang_row in yushang_out["pool"]:
                    yushang_lbc = yushang_row["lbc"]
                    if yushang_lbc is not None and yushang_lbc >= 2:
                        yushang_groups.setdefault(yushang_lbc, []).append(yushang_row)
                yushang_out["ladder"] = [{"lbc": yushang_lbc, "count": len(yushang_stocks), "stocks": yushang_stocks}
                                        for yushang_lbc, yushang_stocks in sorted(yushang_groups.items(), reverse=True)]
                yushang_out["ladder_partial"] = yushang_out["partial"] or any(
                    yushang_row["lbc"] is None for yushang_row in yushang_out["pool"])
        return yushang_out

    yushang_market._yushang_remaining(yushang_deadline)
    yushang_state = yushang_local.time() < _YUSHANG_OPEN if yushang_kind != "lhb" else None
    yushang_out = yushang_market._yushang_cached(("astock", yushang_kind, yushang_target, yushang_default, yushang_state),
                                               75 if yushang_kind != "lhb" else 180, yushang_deadline, yushang_load)
    yushang_now = yushang_market._yushang_now().astimezone(yushang_cn)
    yushang_fetched = datetime.fromisoformat(yushang_out["updated_at"].replace("Z", "+00:00")).astimezone(yushang_cn)
    yushang_stale = yushang_out["trade_date"] != yushang_now.date().isoformat()
    if yushang_kind == "lhb":
        yushang_stale = yushang_stale or yushang_now.time() < _YUSHANG_CLOSE
    else:
        yushang_session = _yushang_session(yushang_now)
        yushang_stale = (yushang_stale or yushang_session is None or yushang_session != _yushang_session(yushang_fetched)
                         or yushang_fetched.date() != yushang_now.date())
    # The two views share the cached source snapshot but not their row counts.
    if path == '/v1/astock/ladder':
        yushang_rows = [yushang_row for yushang_group in yushang_out['ladder'] for yushang_row in yushang_group['stocks']]
        yushang_out = {**yushang_out, 'pool': yushang_rows, 'total': len(yushang_rows),
                       'partial': yushang_out['ladder_partial'], 'total_kind': 'observed_streaks',
                       'markets': sorted({yushang_row['market'] for yushang_row in yushang_rows})}
    yushang_status = 'partial' if yushang_out['partial'] else ('ok' if yushang_out['pool'] else 'empty')
    return {**yushang_out, 'stale': yushang_stale, 'status': yushang_status}

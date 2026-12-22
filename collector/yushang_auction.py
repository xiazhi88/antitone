"""Same-day opening-auction final prints for a small mainland A-share sample."""
from __future__ import annotations

from datetime import datetime, time as yushang_clock, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
import json
import re

import yushang_markets as yushang_market


_YUSHANG_PATH = "/v1/astock/auction"
_YUSHANG_TRENDS = "https://push2his.eastmoney.com/api/qt/stock/trends2/get"
_YUSHANG_DETAIL = "https://stock.gtimg.cn/data/index.php"
_YUSHANG_CN = timezone(timedelta(hours=8))
_YUSHANG_DEFAULT = ("sh600519", "sh688981", "sz000001", "sz300750")
_YUSHANG_MAX_CODES = 4
_YUSHANG_SOURCE = "eastmoney_tencent_opening_auction"
_YUSHANG_START = yushang_clock(9, 15)
_YUSHANG_MATCH = yushang_clock(9, 25)
_YUSHANG_TREND_BUCKET = "09:26"
_YUSHANG_CHECK_TTL = 45.0
_YUSHANG_AFTER_OPEN_TTL = 300.0
_YUSHANG_INFO = {
    "not_started": "北京时间 09:15 前；本榜仅显示 09:25 开盘集合竞价成交结果。",
    "pending": "09:15–09:25 为申报阶段；不展示虚拟撮合，等待 09:25 实际成交。",
    "closed": "周末休市；不使用前一交易日充作当日竞价。",
    "unverified": "未核实当日开盘集合竞价结果；可能尚未发布、休市、未在竞价成交或来源不一致。",
    "ok": "已交叉核实的开盘集合竞价成交样本；按成交价相对来源昨收涨跌幅排序，非全市场。",
}


def _yushang_amount(yushang_raw: str, yushang_max: int) -> Decimal | None:
    if not re.fullmatch(r"[0-9]{1,14}(?:\.[0-9]{1,4})?", yushang_raw):
        return None
    yushang_number = Decimal(yushang_raw)
    return yushang_number if 0 < yushang_number <= yushang_max else None


def _yushang_lots(yushang_raw: str) -> int | None:
    yushang_n = _yushang_amount(yushang_raw, 10**10)
    return int(yushang_n) if yushang_n is not None and yushang_n == int(yushang_n) else None


def _yushang_dated_print(yushang_sym: str, yushang_day: str, yushang_deadline: float) -> tuple | None:
    yushang_exchange = 1 if yushang_sym.startswith("sh") else 0
    yushang_url = yushang_market._yushang_url(_YUSHANG_TRENDS, {
        "secid": f"{yushang_exchange}.{yushang_sym[2:]}",
        "fields1": "f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13",
        "fields2": "f51,f52,f53,f54,f55,f56,f57,f58", "ndays": 1, "iscr": 1,
    })
    yushang_packet = yushang_market._yushang_json(yushang_url, yushang_deadline)
    if type(yushang_packet.get("rc")) is not int or yushang_packet["rc"] != 0 or "data" not in yushang_packet:
        raise RuntimeError("invalid opening auction trend response")
    yushang_data = yushang_packet["data"]
    if yushang_data is None:
        return None
    if (not isinstance(yushang_data, dict) or yushang_data.get("code") != yushang_sym[2:]
            or type(yushang_data.get("market")) is not int or yushang_data["market"] != yushang_exchange):
        raise RuntimeError("opening auction trend response does not identify the requested security")
    yushang_rows = yushang_data.get("trends")
    if yushang_rows is None or yushang_rows == []:
        return None
    if not isinstance(yushang_rows, list) or len(yushang_rows) > 400:
        raise RuntimeError("invalid opening auction trend rows")
    yushang_prefix = f"{yushang_day} {_YUSHANG_TREND_BUCKET},"
    yushang_matches = [yushang_row.split(",") for yushang_row in yushang_rows
                        if isinstance(yushang_row, str) and yushang_row.startswith(yushang_prefix)]
    if len(yushang_matches) != 1 or len(yushang_matches[0]) != 8:
        return None
    _, yushang_open, yushang_close, yushang_high, yushang_low, yushang_qty, yushang_turnover, _ = yushang_matches[0]
    yushang_price = _yushang_amount(yushang_close, 10**6)
    yushang_lot = _yushang_lots(yushang_qty)
    yushang_value = _yushang_amount(yushang_turnover, 10**14)
    yushang_prev = _yushang_amount(str(yushang_data.get("preClose")), 10**6)
    yushang_name = yushang_market._yushang_text(yushang_data.get("name"), 50)
    if (None in (yushang_price, yushang_lot, yushang_value, yushang_prev) or not yushang_name
            or not yushang_name.isprintable() or not all(
                _yushang_amount(yushang_part, 10**6) == yushang_price
                for yushang_part in (yushang_open, yushang_high, yushang_low)
            )):
        return None
    # Published whole lots may omit a residual odd lot. Do not turn that into a fabricated exact share count.
    if abs(yushang_value - yushang_price * (yushang_lot * 100)) > yushang_price * 99 + 1:
        return None
    return yushang_name, yushang_prev, yushang_price, yushang_lot, yushang_value


def _yushang_timed_print(yushang_sym: str, yushang_deadline: float) -> tuple | None:
    yushang_url = yushang_market._yushang_url(_YUSHANG_DETAIL, {
        "appn": "detail", "action": "data", "c": yushang_sym, "p": 0,
    })
    try:
        yushang_raw = yushang_market._yushang_transfer(yushang_url, yushang_deadline).decode("ascii").strip()
        if len(yushang_raw) > 24_000:
            raise ValueError("oversized detail page")
        yushang_prefix = f"v_detail_data_{yushang_sym}="
        if not yushang_raw.startswith(yushang_prefix):
            raise ValueError("unexpected detail wrapper")
        # QQ serves a JavaScript assignment, not executable code in this parser.
        yushang_page = json.loads(yushang_raw[len(yushang_prefix):].removesuffix(";"))
        if (not isinstance(yushang_page, list) or len(yushang_page) != 2 or type(yushang_page[0]) is not int
                or yushang_page[0] != 0 or not isinstance(yushang_page[1], str)):
            raise ValueError("unexpected detail page")
    except (ValueError, RecursionError):
        raise RuntimeError("invalid opening auction detail response") from None
    yushang_ticks = yushang_page[1].split("|")
    yushang_tick = yushang_ticks[0].split("/")
    if (len(yushang_tick) != 7 or yushang_tick[0] != "0"
            or not re.fullmatch(r"09:25:[0-5][0-9]", yushang_tick[1])):
        return None
    # Reject ambiguous second prints in the auction minute: the opening match must be isolated.
    if any(re.fullmatch(r"[0-9]+/09:25:[0-5][0-9]/.*", yushang_next) for yushang_next in yushang_ticks[1:]):
        return None
    yushang_px = _yushang_amount(yushang_tick[2], 10**6)
    yushang_volume = _yushang_lots(yushang_tick[4])
    yushang_amount_value = _yushang_amount(yushang_tick[5], 10**14)
    if None in (yushang_px, yushang_volume, yushang_amount_value):
        return None
    return yushang_tick[1], yushang_px, yushang_volume, yushang_amount_value


def _yushang_verify(yushang_sym: str, yushang_day: str, yushang_deadline: float) -> tuple[dict | None, datetime]:
    yushang_dated = _yushang_dated_print(yushang_sym, yushang_day, yushang_deadline)
    if yushang_dated is None:
        return None, yushang_market._yushang_now()
    yushang_timed = _yushang_timed_print(yushang_sym, yushang_deadline)
    yushang_received = yushang_market._yushang_now()
    if yushang_timed is None:
        return None, yushang_received
    yushang_name, yushang_prev, yushang_price, yushang_volume, yushang_amount_value = yushang_dated
    yushang_hms, yushang_qq_px, yushang_qq_vol, yushang_qq_amt = yushang_timed
    # Tencent's first-page row has time but no date; only take its print when it independently
    # agrees with EastMoney's exact dated auction trade (whose public chart labels the bucket 09:26).
    if (yushang_qq_px != yushang_price or yushang_qq_vol != yushang_volume
            or abs(yushang_qq_amt - yushang_amount_value) > 1):
        return None, yushang_received
    yushang_stamp = datetime.fromisoformat(f"{yushang_day}T{yushang_hms}").replace(tzinfo=_YUSHANG_CN)
    if yushang_stamp > yushang_received or yushang_received.astimezone(_YUSHANG_CN).date().isoformat() != yushang_day:
        return None, yushang_received
    yushang_pct = ((yushang_price - yushang_prev) * 100 / yushang_prev).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return {
        "code": yushang_sym[2:], "symbol": yushang_sym, "name": yushang_name, "price": float(yushang_price),
        "prev_close": float(yushang_prev), "pct": float(yushang_pct), "reason": "样本·开盘集合竞价成交",
        "volume": yushang_volume, "amount": float(yushang_amount_value), "trade_date": yushang_day,
        "trade_time": yushang_stamp.isoformat(timespec="seconds"),
        "updated_at": yushang_market._yushang_iso(yushang_received),
    }, yushang_received


def _yushang_payload(yushang_status: str, yushang_symbols: tuple[str, ...], yushang_custom: bool,
                     yushang_rows: list[dict], yushang_updated: datetime | None) -> dict:
    yushang_ranked = sorted(yushang_rows, key=lambda yushang_row: (
        -(Decimal(str(yushang_row["price"])) / Decimal(str(yushang_row["prev_close"]))),
        -yushang_row["amount"], yushang_row["code"],
    ))
    yushang_found = {yushang_row["symbol"] for yushang_row in yushang_ranked}
    return {
        "pool": yushang_ranked, "total": len(yushang_ranked),
        "trade_date": yushang_ranked[0]["trade_date"] if yushang_ranked else None,
        "as_of": max((yushang_row["trade_time"] for yushang_row in yushang_ranked), default=None),
        "source": _YUSHANG_SOURCE, "updated_at": yushang_market._yushang_iso(yushang_updated),
        "stale": yushang_status == "unverified", "partial": True, "status": yushang_status,
        "scope": "requested_sample" if yushang_custom else "default_sample", "basis": "opening_auction_final",
        "sample_size": len(yushang_symbols), "missing": [
            yushang_sym[2:] for yushang_sym in yushang_symbols if yushang_sym not in yushang_found
        ],
        "price_unit": "CNY", "volume_unit": "lot", "shares_per_lot": 100, "amount_unit": "CNY",
        "note": _YUSHANG_INFO[yushang_status],
    }


def yushang_auction_request(path: str, query: str, yushang_deadline: float) -> dict | None:
    """Handle the exact route; decode only the optional, bounded `codes` list."""
    if path != _YUSHANG_PATH:
        return None
    yushang_query = yushang_market._yushang_params(query, {"codes"})
    yushang_custom = "codes" in yushang_query
    yushang_symbols = _YUSHANG_DEFAULT
    if yushang_custom:
        yushang_raw_codes = yushang_query["codes"].split(",")
        if len(yushang_raw_codes) > _YUSHANG_MAX_CODES:
            raise ValueError("opening auction supports at most four symbols")
        yushang_symbols = tuple(dict.fromkeys(yushang_market._yushang_symbol(yushang_code, yushang_equity=True)
                                               for yushang_code in yushang_raw_codes))
        if any(yushang_sym[:2] not in ("sh", "sz") for yushang_sym in yushang_symbols):
            raise ValueError("opening auction sample supports Shanghai and Shenzhen A-shares only")

    yushang_local = yushang_market._yushang_now().astimezone(_YUSHANG_CN)
    yushang_day = yushang_local.date().isoformat()
    if yushang_local.weekday() >= 5:
        return _yushang_payload("closed", yushang_symbols, yushang_custom, [], None)
    if yushang_local.time() < _YUSHANG_START:
        return _yushang_payload("not_started", yushang_symbols, yushang_custom, [], None)
    if yushang_local.time() < _YUSHANG_MATCH:
        return _yushang_payload("pending", yushang_symbols, yushang_custom, [], None)

    yushang_rows = []
    yushang_updated = None
    yushang_errors = 0
    yushang_ttl = _YUSHANG_CHECK_TTL if yushang_local.time() < yushang_clock(9, 35) else _YUSHANG_AFTER_OPEN_TTL
    for yushang_sym in yushang_symbols:
        try:
            yushang_row, yushang_at = yushang_market._yushang_cached(
                ("opening-auction", yushang_day, yushang_sym), yushang_ttl, yushang_deadline,
                lambda: _yushang_verify(yushang_sym, yushang_day, yushang_deadline),
            )
        except RuntimeError:
            yushang_errors += 1
            continue
        if yushang_row is not None:
            yushang_rows.append(yushang_row)
        yushang_updated = max(yushang_updated, yushang_at) if yushang_updated else yushang_at
    if not yushang_rows and yushang_errors:
        raise RuntimeError("opening auction upstream unavailable") from None
    if yushang_market._yushang_now().astimezone(_YUSHANG_CN).date().isoformat() != yushang_day:
        return _yushang_payload("unverified", yushang_symbols, yushang_custom, [], None)
    return _yushang_payload("ok" if yushang_rows else "unverified", yushang_symbols, yushang_custom,
                            yushang_rows, yushang_updated)

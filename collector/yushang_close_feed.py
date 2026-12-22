"""Bounded public observations for the current Beijing close; no database I/O."""
from __future__ import annotations

from datetime import date, datetime, time as yushang_clock
from hashlib import sha256
import json
import math
import time

import yushang_astock as yushang_stock
import yushang_markets as yushang_market

_YUSHANG_INDICES = ("sh000001", "sz399001", "sz399006", "sh000300", "sh000688")
_YUSHANG_AMOUNT_TICKERS = ("sh000001", "sz399106")  # 上证综指、深证综指 market totals, not constituent turnover.
_YUSHANG_ETFS = ("sh512480", "sh512690", "sh512800", "sh512000", "sh512170", "sh515030",
                 "sz159928", "sh512400", "sh512660", "sh515000")
_YUSHANG_QUOTE_BATCH = tuple(sorted(set(_YUSHANG_INDICES + _YUSHANG_AMOUNT_TICKERS + _YUSHANG_ETFS)))
_YUSHANG_CN = yushang_market._YUSHANG_CN
_YUSHANG_CLOSE_HOUR = yushang_clock(15)
_YUSHANG_POOL_NAMES = {"zt": "涨停池", "zb": "炸板池", "dt": "跌停池"}


def _yushang_is_post_close(yushang_at: datetime, yushang_day: date) -> bool:
    yushang_local = yushang_at.astimezone(_YUSHANG_CN)
    return yushang_local.date() == yushang_day and yushang_local.time() >= _YUSHANG_CLOSE_HOUR


def _yushang_source_time(yushang_value, yushang_day: date, yushang_now: datetime) -> datetime | None:
    if not isinstance(yushang_value, str) or len(yushang_value) > 32:
        return None
    try:
        yushang_stamp = datetime.fromisoformat(yushang_value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if yushang_stamp.tzinfo is None or yushang_stamp > yushang_now or not _yushang_is_post_close(yushang_stamp, yushang_day):
        return None
    return yushang_stamp


def _yushang_point(yushang_row: dict, yushang_code: str, yushang_day: date, yushang_now: datetime) -> dict | None:
    yushang_stamp = _yushang_source_time(yushang_row.get("quote_time"), yushang_day, yushang_now)
    yushang_name = yushang_market._yushang_plain_market_name(yushang_row.get("name"))
    yushang_price = yushang_market._yushang_number(yushang_row.get("price"))
    yushang_pct = yushang_market._yushang_number(yushang_row.get("change_percent"))
    if (not yushang_stamp or not yushang_name or not yushang_price or yushang_price < 0
            or yushang_pct is None or not -100 <= yushang_pct <= 1e6):
        return None
    return {"code": yushang_code, "name": yushang_name, "price": yushang_price, "pct": yushang_pct,
            "source": "腾讯行情", "as_of": yushang_market._yushang_iso(yushang_stamp)}


def _yushang_rank(yushang_rows: list[dict]) -> list[dict]:
    return sorted(yushang_rows, key=lambda yushang_row: (-yushang_row["pct"], yushang_row["code"]))


def _yushang_industry_rank(yushang_day: date, yushang_deadline: float) -> list[dict]:
    yushang_top_total, yushang_top = yushang_market._yushang_industry_page(True, yushang_deadline)
    yushang_top_stamps = {yushang_row["as_of"] for yushang_row in yushang_top}
    yushang_now = yushang_market._yushang_now()
    if any(not _yushang_source_time(yushang_stamp, yushang_day, yushang_now) for yushang_stamp in yushang_top_stamps):
        raise RuntimeError("Eastmoney industry ranking time mismatch")
    if len(yushang_top) == yushang_top_total:
        return _yushang_rank(yushang_top)
    yushang_bottom_total, yushang_bottom = yushang_market._yushang_industry_page(False, yushang_deadline)
    if yushang_top_total != yushang_bottom_total:
        raise RuntimeError("Eastmoney industry ranking total changed")
    yushang_stamps = {yushang_row["as_of"] for yushang_row in yushang_bottom}
    if yushang_stamps != yushang_top_stamps:
        raise RuntimeError("Eastmoney industry ranking sides are not from the same observation")
    yushang_by_code = {yushang_row["code"]: yushang_row for yushang_row in yushang_top}
    for yushang_row in yushang_bottom:
        if yushang_row["code"] in yushang_by_code and yushang_by_code[yushang_row["code"]] != yushang_row:
            raise RuntimeError("Eastmoney industry ranking sides disagree")
        yushang_by_code[yushang_row["code"]] = yushang_row
    if (len(yushang_by_code) != min(yushang_top_total, len(yushang_top) + len(yushang_bottom))
            or (yushang_top_total >= len(yushang_top) + len(yushang_bottom) and yushang_top[-1]["pct"] < yushang_bottom[-1]["pct"])):
        raise RuntimeError("Eastmoney industry ranking incomplete or out of order")
    return _yushang_rank(list(yushang_by_code.values()))


def _yushang_etf_rank(yushang_points: dict) -> list[dict]:
    # Do not relabel an ETF as an industry or present an incomplete watchlist as a complete ranking.
    if any(yushang_code not in yushang_points or "ETF" not in yushang_points[yushang_code]["name"].upper()
           for yushang_code in _YUSHANG_ETFS):
        return []
    return _yushang_rank([{**{yushang_key: yushang_value for yushang_key, yushang_value in yushang_points[yushang_code].items()
                            if yushang_key != "price"}, "proxy": yushang_code} for yushang_code in _YUSHANG_ETFS])


def _yushang_pool_summary(yushang_kind: str, yushang_rows: list[dict]) -> dict:
    yushang_members = sorted((yushang_row["code"], yushang_row["streak"]) for yushang_row in yushang_rows)
    yushang_digest = sha256(json.dumps(yushang_members, separators=(",", ":")).encode("ascii")).hexdigest()
    yushang_out = {"total": len(yushang_rows), "source": "东方财富" + _YUSHANG_POOL_NAMES[yushang_kind],
                   "scope": "东方财富涨停板专题池（源口径）", "as_of": None, "digest": yushang_digest}
    if yushang_kind == "zt":
        yushang_high = max((yushang_row["streak"] for yushang_row in yushang_rows), default=None)
        yushang_out["leaders"] = [{"code": yushang_row["code"], "name": yushang_row["name"], "lbc": yushang_high}
                                  for yushang_row in sorted(yushang_rows, key=lambda yushang_row: yushang_row["code"])
                                  if yushang_row["streak"] == yushang_high]
    return yushang_out


def yushang_fetch_close(day: str, deadline: float) -> dict:
    """Fetch one current post-close observation; storage independently confirms untimed pools."""
    yushang_day = yushang_stock._yushang_civil_date(day)
    if (yushang_day is None or yushang_day.weekday() >= 5
            or not _yushang_is_post_close(yushang_market._yushang_now(), yushang_day)):
        raise ValueError("expected the current Beijing weekday on or after close")
    if type(deadline) not in (float, int) or not math.isfinite(deadline):
        raise ValueError("expected a finite monotonic deadline")
    yushang_out = dict(trade_date=day, collected_at=None, indices=[], breadth=None, sectors=[], sector_basis=None,
                       zt=None, zb=None, dt=None, amount=None, amount_scope=None, amount_source=None)

    def yushang_optional(yushang_fn, *yushang_args, yushang_seconds, **yushang_kwargs):
        try:
            yushang_market._yushang_remaining(deadline)
            return yushang_fn(*yushang_args, yushang_deadline=min(deadline, time.monotonic() + yushang_seconds), **yushang_kwargs)
        except yushang_stock.YushangPoolConflict:
            yushang_out['pool_conflicts'] = {'zb': 'limit_price'}
            return None
        except RuntimeError:
            return None

    yushang_quotes = yushang_optional(yushang_market._yushang_quotes, _YUSHANG_QUOTE_BATCH,
                                      yushang_seconds=9.0, yushang_close=True) or {}
    yushang_now = yushang_market._yushang_now()
    yushang_points = {yushang_code: yushang_point for yushang_code, yushang_quote in yushang_quotes.items()
                      if (yushang_point := _yushang_point(yushang_quote, yushang_code, yushang_day, yushang_now)) is not None}
    yushang_out["indices"] = [yushang_points[yushang_code] for yushang_code in _YUSHANG_INDICES if yushang_code in yushang_points]
    if all(yushang_code in yushang_points for yushang_code in _YUSHANG_AMOUNT_TICKERS):
        yushang_amounts = [yushang_quotes[yushang_code].get("amount") for yushang_code in _YUSHANG_AMOUNT_TICKERS]
        if all(type(yushang_amount) is int and yushang_amount > 0 for yushang_amount in yushang_amounts):
            yushang_out.update(amount=sum(yushang_amounts), amount_scope="沪深合计（不含北交所；沪深综指行情成交额）",
                               amount_source="腾讯行情（上证综指、深证综指）")

    yushang_breadth = yushang_optional(yushang_market._yushang_breadth, yushang_seconds=8.0)
    if yushang_breadth and _yushang_source_time(yushang_breadth.get("as_of"), yushang_day, yushang_market._yushang_now()):
        # The live adapter's partial flag is for missing industry/amount detail, not the verified counts.
        yushang_out["breadth"] = {yushang_key: yushang_breadth[yushang_key] for yushang_key in
                                  ("adv", "dec", "flat", "total", "as_of")}
        yushang_out["breadth"].update(scope="沪深A股（不含北交所、停牌）", source="乐咕乐股", amount=None)

    yushang_pools = {}
    for yushang_kind in _YUSHANG_POOL_NAMES:
        yushang_rows = yushang_optional(yushang_stock._yushang_close_topic, yushang_kind, yushang_day,
                                        yushang_seconds=8.0)
        if yushang_rows is not None:
            yushang_pools[yushang_kind] = yushang_rows
    yushang_members = {yushang_kind: {yushang_row["code"] for yushang_row in yushang_rows}
                       for yushang_kind, yushang_rows in yushang_pools.items()}
    yushang_conflicting = set()
    # A failed upper seal and a lower-limit close can coexist (天地板). An upper-limit
    # close cannot simultaneously be a failed upper seal or a lower-limit close.
    for yushang_kind in ("zb", "dt"):
        if yushang_members.get("zt", set()) & yushang_members.get(yushang_kind, set()):
            yushang_conflicting.update(("zt", yushang_kind))
    if yushang_conflicting:
        yushang_out.setdefault('pool_conflicts', {}).update({k: 'overlap' for k in sorted(yushang_conflicting)})
    for yushang_kind, yushang_rows in yushang_pools.items():
        if yushang_kind not in yushang_conflicting:
            yushang_out[yushang_kind] = _yushang_pool_summary(yushang_kind, yushang_rows)

    yushang_sectors = yushang_optional(_yushang_industry_rank, yushang_day, yushang_seconds=10.0)
    if yushang_sectors:
        yushang_out.update(sectors=yushang_sectors, sector_basis="industry")
    else:
        yushang_sectors = _yushang_etf_rank(yushang_points)
        if yushang_sectors:
            yushang_out.update(sectors=yushang_sectors, sector_basis="etf")

    yushang_end = yushang_market._yushang_now()
    if not _yushang_is_post_close(yushang_end, yushang_day):
        raise RuntimeError("close observation crossed the Beijing session date")
    yushang_out["collected_at"] = yushang_market._yushang_iso(yushang_end)
    return yushang_out

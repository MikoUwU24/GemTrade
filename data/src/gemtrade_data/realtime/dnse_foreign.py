"""DNSE's daily cumulative foreign totals. Amounts already use VND, unlike trade prices."""

import re
from collections.abc import Mapping
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation

from pydantic import ValidationError

from gemtrade_data.adapters.base import SourceAuthError, SourceSymbolError, SourceUnavailable
from gemtrade_data.adapters.dnse_client import DnseClient
from gemtrade_data.contracts import ForeignFlow
from gemtrade_data.marketdata.clock import VIETNAM_TZ
from gemtrade_data.realtime.dnse_fields import UnmappableMessageError, parse_dnse_time
from gemtrade_data.realtime.seq_marks import vn_date

FOREIGN_PATH = "/price/{symbol}/foreign-trading"
LAST_SECOND = 86_399
MAX_SAFE_INTEGER = 2**53 - 1


def _total(raw: Mapping[str, object], field: str) -> int:
    try:
        number = Decimal(str(raw.get(field)))
    except InvalidOperation as exc:
        raise UnmappableMessageError(f"bad_foreign_{field}") from exc
    if not number.is_finite() or not 0 <= number <= MAX_SAFE_INTEGER or number % 1:
        raise UnmappableMessageError(f"bad_foreign_{field}")
    return int(number)


def map_foreign_row(raw: Mapping[str, object]) -> ForeignFlow:
    bought = _total(raw, "totalBuyVolume")
    sold = _total(raw, "totalSellVolume")
    buy_value = _total(raw, "totalBuyTradedAmount")
    sell_value = _total(raw, "totalSellTradedAmount")
    room_field = "foreignerOrderLimitQuantity"
    try:
        return ForeignFlow.model_validate(
            {
                "symbol": raw.get("symbol"),
                "ts": parse_dnse_time(raw.get("transactTime") or raw.get("time")),
                "buyVolume": bought,
                "buyValue": buy_value,
                "sellVolume": sold,
                "sellValue": sell_value,
                "netVolume": bought - sold,
                "netValue": buy_value - sell_value,
                "roomRemaining": _total(raw, room_field)
                if raw.get(room_field) is not None
                else None,
            }
        )
    except (ValidationError, OverflowError) as exc:
        raise UnmappableMessageError("bad_foreign_snapshot") from exc


def _first_snapshot(rows: object, symbol: str, day: date) -> ForeignFlow | None:
    if not isinstance(rows, list):
        raise SourceUnavailable(f"DNSE response missing foreigners for {symbol} {day}")
    if not rows:
        return None
    if not isinstance(rows[0], Mapping):
        raise SourceUnavailable(f"DNSE invalid foreign snapshot for {symbol} {day}")
    try:
        flow = map_foreign_row(rows[0])
        if flow.symbol == symbol and vn_date(flow.ts) == day:
            return flow
    except (ValueError, OSError, OverflowError) as exc:
        raise SourceUnavailable(f"DNSE invalid foreign fields for {symbol} {day}") from exc
    raise SourceUnavailable(f"DNSE foreign snapshot does not match {symbol} {day}")


_CREDENTIAL_ERROR = re.compile(r"HTTP 40[13]\b")


def fetch_foreign_day(client: DnseClient, symbol: str, day: date) -> ForeignFlow | None:
    """Request exactly one Vietnam day, inclusive. The first DESC row is already cumulative."""
    start = int(datetime.combine(day, time.min, tzinfo=VIETNAM_TZ).timestamp())
    try:
        body = client.get(
            FOREIGN_PATH.format(symbol=symbol),
            {
                "boardId": "G1",
                "from": start,
                "to": start + LAST_SECOND,
                "order": "DESC",
                "limit": 1,
            },
        )
    except SourceAuthError as exc:
        # The shared client classifies non-symbol 400s as auth errors.
        if "HTTP 400" in str(exc) and "range exceeds maximum time range" in str(exc).lower():
            raise SourceUnavailable(f"DNSE rejected foreign date range for {symbol} {day}") from exc
        if _CREDENTIAL_ERROR.search(str(exc)):
            raise
        # 404 and other 400s concern this symbol (delisted, renamed, no board); the run goes on.
        raise SourceSymbolError(f"DNSE refused foreign data for {symbol} {day}: {exc}") from exc
    return _first_snapshot(body.get("foreigners"), symbol, day)

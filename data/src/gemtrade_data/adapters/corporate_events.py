import re
from collections.abc import Sequence
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation
from typing import Protocol
from zoneinfo import ZoneInfo

from gemtrade_data.jobs.corporate_actions import (
    CorporateSource,
    Observation,
    cash_from_par_percent,
    normalize_ratio,
)

VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")

TITLE_TO_KIND: dict[str, str] = {
    "Trả cổ tức bằng tiền mặt": "cash_dividend",
    "Trả cổ tức bằng cổ phiếu": "stock_dividend",
    "Thưởng cổ phiếu": "bonus_shares",
}

_CASH_VND_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*đồng\s*/\s*CP", re.IGNORECASE)
_PERCENT_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*%")
_RATIO_RE = re.compile(r"tỷ lệ\s*(\d+)\s*:\s*(\d+)", re.IGNORECASE)


class CorporateEventSource(Protocol):
    name: CorporateSource
    # Rows the last fetch() could not parse; reported in the sync run detail.
    last_skipped: int

    def fetch(self, symbols: Sequence[str], since: date) -> list[Observation]: ...


def parse_event_date(value: object) -> date | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.astimezone(VN_TZ).date() if value.tzinfo else value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, int | float) and not isinstance(value, bool):
        return datetime.fromtimestamp(float(value) / 1000.0, tz=UTC).astimezone(VN_TZ).date()
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            return date.fromisoformat(text[:10])
        except ValueError:
            return None
    return None


def _parse_decimal(raw: str) -> Decimal | None:
    try:
        return Decimal(raw.replace(",", "."))
    except InvalidOperation:
        return None


def parse_cash_per_share(description: str) -> int | None:
    vnd_match = _CASH_VND_RE.search(description)
    if vnd_match:
        val = _parse_decimal(vnd_match.group(1))
        if val is None or val != val.to_integral_value() or val <= 0:
            return None
        return int(val)
    pct_match = _PERCENT_RE.search(description)
    if pct_match:
        val = _parse_decimal(pct_match.group(1))
        if val is None or val <= 0:
            return None
        try:
            return cash_from_par_percent(val)
        except ValueError:
            return None
    return None


def parse_share_ratio(description: str) -> tuple[int, int] | None:
    ratio_match = _RATIO_RE.search(description)
    if ratio_match:
        den = int(ratio_match.group(1))
        num = int(ratio_match.group(2))
        if num <= 0 or den <= 0:
            return None
        return normalize_ratio(num, den)
    pct_match = _PERCENT_RE.search(description)
    if pct_match:
        val = _parse_decimal(pct_match.group(1))
        if val is None or val != val.to_integral_value() or val <= 0:
            return None
        return normalize_ratio(int(val), 100)
    return None


def build_observation(
    *,
    source: CorporateSource,
    symbol: object,
    title: object,
    ex_date_raw: object,
    record_date_raw: object,
    payment_date_raw: object,
    description: object,
    raw: dict[str, object],
) -> Observation | None:
    if not isinstance(symbol, str) or not symbol.strip():
        return None
    if not isinstance(title, str):
        return None
    kind = TITLE_TO_KIND.get(title.strip())
    if kind is None:
        return None
    ex_date = parse_event_date(ex_date_raw)
    if ex_date is None:
        return None
    desc = description if isinstance(description, str) else ""
    record_date = parse_event_date(record_date_raw)
    payment_date = parse_event_date(payment_date_raw)

    if kind == "cash_dividend":
        cash = parse_cash_per_share(desc)
        if cash is None:
            return None
        return Observation(
            source=source,
            symbol=symbol.strip().upper(),
            kind=kind,
            ex_date=ex_date,
            record_date=record_date,
            payment_date=payment_date,
            cash_per_share=cash,
            ratio_numerator=None,
            ratio_denominator=None,
            raw=raw,
        )

    ratio = parse_share_ratio(desc)
    if ratio is None:
        return None
    return Observation(
        source=source,
        symbol=symbol.strip().upper(),
        kind=kind,
        ex_date=ex_date,
        record_date=record_date,
        payment_date=None,
        cash_per_share=None,
        ratio_numerator=ratio[0],
        ratio_denominator=ratio[1],
        raw=raw,
    )

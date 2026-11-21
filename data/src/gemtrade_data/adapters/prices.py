from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal

from gemtrade_data.domain import InstrumentKind

PRICE_SCALE: dict[InstrumentKind, int] = {
    "stock": 0,
    "etf": 0,
    "cw": 0,
    "future": 1,
    "index": 2,
}


def to_int_price(raw: str | int | float, kind: InstrumentKind) -> int:
    scaled = Decimal(str(raw)) * Decimal(10) ** PRICE_SCALE[kind]
    return int(scaled.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def parse_vn_date(value: str) -> date:
    text = value.strip()
    pattern = "%Y-%m-%d" if text[:4].isdigit() else "%d/%m/%Y"
    return datetime.strptime(text, pattern).date()

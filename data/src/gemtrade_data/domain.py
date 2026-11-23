import datetime
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

Exchange = Literal["HOSE", "HNX", "UPCOM", "INDEX"]
InstrumentKind = Literal["stock", "etf", "cw", "future", "index"]


@dataclass(frozen=True, slots=True)
class InstrumentInfo:
    symbol: str
    exchange: Exchange
    name: str | None
    kind: InstrumentKind
    price_scale: int


@dataclass(frozen=True, slots=True)
class DailyBar:
    symbol: str
    date: datetime.date
    open: int
    high: int
    low: int
    close: int
    volume: int
    source: str


@dataclass(frozen=True, slots=True)
class AdjustmentEvent:
    symbol: str
    detected_on: datetime.date
    ref_date: datetime.date
    old_close: int
    new_close: int
    factor: Decimal
    source: str


@dataclass(frozen=True, slots=True)
class QualityIssue:
    symbol: str
    date: datetime.date | None
    rule: str
    severity: Literal["error", "warn"]
    detail: str

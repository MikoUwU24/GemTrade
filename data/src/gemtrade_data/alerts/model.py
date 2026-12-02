"""Pure domain models for alert evaluation and firing policy."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date


@dataclass(frozen=True, slots=True)
class BarInput:
    """Single OHLCV bar in instrument scaled-int price units."""

    start_ms: int
    open: int
    high: int
    low: int
    close: int
    volume: int
    reference: int | None = None


@dataclass(frozen=True, slots=True)
class AlertState:
    """Minimal alert firing state required by the firing policy (BR-63)."""

    id: str
    mode: str
    cooldown_sec: int
    status: str
    last_fired_at_ms: int | None
    last_fired_bar_ts_ms: int | None
    last_fired_trading_date: date | None

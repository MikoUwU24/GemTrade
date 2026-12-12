"""Prioritized DNSE stream symbol universe and connection-budget enforcement."""

import logging
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Final

import psycopg

from gemtrade_data.adapters.dnse_source import INDEX_SYMBOLS
from gemtrade_data.realtime.reference_prices import InstrumentMeta

EXCHANGES: Final = ("HOSE", "HNX", "UPCOM")
CONTINUOUS_FUTURES_ALIASES: Final = ("VN30F1M", "VN30F2M")
VN30_FUTURE_LIKE_PATTERN: Final = "41I1%"

_UNIVERSE_SQL: Final = """
SELECT symbol
FROM instruments
WHERE market = 'vn'
  AND status = 'listed'
  AND (
    (kind = 'index' AND symbol = ANY(%s))
    OR (kind = 'future' AND symbol LIKE %s)
    OR (kind IN ('stock', 'etf') AND exchange = ANY(%s))
  )
ORDER BY
  CASE
    WHEN kind = 'index' THEN 0
    WHEN kind = 'future' THEN 1
    WHEN exchange = 'HOSE' THEN 2
    WHEN exchange = 'HNX' THEN 3
    WHEN exchange = 'UPCOM' THEN 4
    ELSE 5
  END,
  symbol ASC
"""


def validate_exchanges(exchanges: Sequence[str]) -> tuple[str, ...]:
    """Normalize and validate requested stock/ETF exchanges against `EXCHANGES`."""
    if not exchanges:
        raise ValueError(f"exchanges must not be empty; choose from {list(EXCHANGES)}")
    normalized = tuple(name.strip().upper() for name in exchanges)
    unknown = [name for name in normalized if name not in EXCHANGES]
    if unknown:
        raise ValueError(f"unknown exchanges {unknown}; choose from {list(EXCHANGES)}")
    return tuple(dict.fromkeys(normalized))


def load_universe(conn: psycopg.Connection, exchanges: Sequence[str]) -> list[str]:
    """Return listed stream symbols ordered by priority without continuous-future aliases.

    Priority: indices -> VN30 futures (`41I1%`) -> HOSE -> HNX -> UPCOM (each sorted by symbol).
    Listed indices and VN30 futures are always included regardless of `exchanges`.
    """
    selected = validate_exchanges(exchanges)
    rows = conn.execute(
        _UNIVERSE_SQL, (list(INDEX_SYMBOLS), VN30_FUTURE_LIKE_PATTERN, list(selected))
    ).fetchall()
    return [str(row[0]) for row in rows]


logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ForeignPlan:
    stream: tuple[str, ...]
    poll: Mapping[str, str]


def foreign_plan(
    symbols: Sequence[str], instruments: Mapping[str, InstrumentMeta], exchanges: str
) -> ForeignPlan:
    if not exchanges.strip():
        return ForeignPlan((), {})
    selected = validate_exchanges(exchanges.split(","))
    if selected != ("HOSE",):
        raise ValueError("--foreign-exchanges supports HOSE only; HNX and UPCOM use REST")
    stocks = {
        sym: meta.exchange
        for sym in symbols
        if (meta := instruments.get(sym)) and meta.kind == "stock" and meta.status == "listed"
    }
    return ForeignPlan(
        tuple(sym for sym, market in stocks.items() if market in selected),
        {sym: market for sym, market in stocks.items() if market in ("HNX", "UPCOM")},
    )


def fit_foreign_to_capacity(plan: ForeignPlan, *, used_pairs: int, capacity: int) -> ForeignPlan:
    """Keep trade ticks within DNSE capacity; foreign streams that do not fit go to the poller.

    Each new HOSE listing costs two pairs (trade and foreign); a few would otherwise stop every
    realtime feature, not just foreign flows.
    """
    room = max(capacity - used_pairs, 0)
    if len(plan.stream) <= room:
        return plan
    overflow = plan.stream[room:]
    logger.warning(
        "foreign stream for %d HOSE symbols exceeds DNSE capacity (%d of %d pairs used); "
        "polling them over REST instead",
        len(overflow),
        used_pairs,
        capacity,
    )
    return ForeignPlan(plan.stream[:room], {**plan.poll, **dict.fromkeys(overflow, "HOSE")})


def check_budget(
    symbols: Sequence[str],
    *,
    max_pairs: int,
    max_connections: int,
    session_channels: int,
    foreign_symbols: Sequence[str] = (),
) -> int:
    """Return required DNSE connections, or raise `ValueError` when over capacity."""
    if max_pairs <= 0 or max_connections <= 0 or session_channels < 0:
        raise ValueError(
            f"invalid DNSE budget parameters: max_pairs={max_pairs}, "
            f"max_connections={max_connections}, session_channels={session_channels}"
        )
    total_pairs = len(symbols) + session_channels + len(set(foreign_symbols))
    capacity = max_pairs * max_connections
    if total_pairs > capacity:
        raise ValueError(
            f"universe requires {total_pairs} pairs, exceeding DNSE capacity of {capacity} "
            f"({max_connections} connections x {max_pairs} pairs); subscribe fewer exchanges"
        )
    if total_pairs == 0:
        return 0
    return math.ceil(total_pairs / max_pairs)

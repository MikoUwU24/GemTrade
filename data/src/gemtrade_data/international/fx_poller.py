"""Yahoo FX rate poller (`EURUSD`, `GBPUSD`, `USDJPY`) writing to `fx_rates` (F-31, BR-189)."""

from __future__ import annotations

import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal, Protocol

import psycopg

from gemtrade_data.adapters.base import SourceSymbolError, SourceUnavailable
from gemtrade_data.international.yahoo_client import YahooChart

logger = logging.getLogger(__name__)

FX_PAIRS: tuple[tuple[str, str], ...] = (
    ("EURUSD", "EURUSD=X"),
    ("GBPUSD", "GBPUSD=X"),
    ("USDJPY", "JPY=X"),
)
FX_SOURCE = "yahoo"
FX_INTERVAL = "15m"
FX_RANGE = "5d"
_RATE_QUANT = Decimal("0.00000001")

_UPSERT_FX_RATE_SQL = """
INSERT INTO fx_rates (pair, ts, rate, source)
VALUES (%s, %s, %s, %s)
ON CONFLICT (pair, ts) DO UPDATE SET
  rate = EXCLUDED.rate,
  source = EXCLUDED.source
"""


class AsyncYahooChartClient(Protocol):
    async def chart(
        self,
        symbol: str,
        *,
        interval: str = "1d",
        range_str: str | None = None,
        start: date | datetime | None = None,
        end: date | datetime | None = None,
        events: str | None = None,
        price_scale: int = 2,
    ) -> YahooChart: ...


class FxRatesStore(Protocol):
    def upsert_rate(self, row: FxRateRow) -> None: ...


@dataclass(frozen=True, slots=True)
class FxRateRow:
    """One row for `fx_rates (pair, ts, rate, source)`."""

    pair: str
    ts: datetime
    rate: Decimal
    source: str = FX_SOURCE


@dataclass(frozen=True, slots=True)
class FxPollOutcome:
    """Result summary of one `poll_fx` cycle."""

    status: Literal["success", "partial", "failed"]
    written: int
    pairs_ok: int
    pairs_failed: list[str]


class FxRatesRepo:
    """Postgres repository for `fx_rates` supporting test `conn` or daemon `connect` factory."""

    def __init__(
        self,
        conn: psycopg.Connection | None = None,
        *,
        connect: Callable[[], psycopg.Connection] | None = None,
    ) -> None:
        if conn is None and connect is None:
            raise ValueError("FxRatesRepo requires either `conn` or `connect`")
        self._conn = conn
        self._connect = connect

    def _connection(self) -> psycopg.Connection:
        if self._connect is not None and (
            self._conn is None or self._conn.closed or self._conn.broken
        ):
            self._conn = self._connect()
        assert self._conn is not None
        return self._conn

    def close(self) -> None:
        if self._connect is not None and self._conn is not None and not self._conn.closed:
            self._conn.close()
            self._conn = None

    def upsert_rate(self, row: FxRateRow) -> None:
        """Idempotently upsert one FX rate row inside its own transaction."""
        if row.rate <= 0:
            raise ValueError(f"FX rate must be positive for {row.pair}, got {row.rate}")
        conn = self._connection()
        with conn.transaction():
            conn.execute(
                _UPSERT_FX_RATE_SQL,
                (row.pair, row.ts.astimezone(UTC), row.rate, row.source),
            )


def _fx_status(pairs_ok: int, failed_count: int) -> Literal["success", "partial", "failed"]:
    if failed_count == 0:
        return "success"
    if pairs_ok == 0:
        return "failed"
    return "partial"


async def poll_fx(
    now: datetime,
    *,
    client: AsyncYahooChartClient,
    repo: FxRatesStore,
    pairs: Sequence[tuple[str, str]] = FX_PAIRS,
) -> FxPollOutcome:
    """Fetch Yahoo 15m FX charts, store the last non-null close per pair, and isolate failures."""
    del now
    written = 0
    pairs_ok = 0
    pairs_failed: list[str] = []

    for pair, yahoo_sym in pairs:
        try:
            chart = await client.chart(yahoo_sym, interval=FX_INTERVAL, range_str=FX_RANGE)
            point = chart.last_non_null_close()
            if point is None:
                raise ValueError(f"no non-null close in Yahoo chart for {yahoo_sym}")
            rate = point.close.quantize(_RATE_QUANT, rounding=ROUND_HALF_UP)
            if rate <= 0:
                raise ValueError(f"non-positive FX rate {rate} for {yahoo_sym}")
            repo.upsert_rate(FxRateRow(pair=pair, ts=point.ts, rate=rate, source=FX_SOURCE))
        except (SourceUnavailable, SourceSymbolError, ValueError, psycopg.Error) as exc:
            logger.warning("FX poll failed for %s (%s): %s", pair, yahoo_sym, exc)
            pairs_failed.append(pair)
            continue
        written += 1
        pairs_ok += 1

    return FxPollOutcome(
        status=_fx_status(pairs_ok, len(pairs_failed)),
        written=written,
        pairs_ok=pairs_ok,
        pairs_failed=pairs_failed,
    )

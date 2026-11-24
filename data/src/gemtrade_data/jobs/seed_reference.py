"""seed-reference: today's ref/ceil/floor per tradable instrument from DNSE security_definition.

REST `/price/{symbol}/secdef` takes one symbol per request (a comma list returns `[]`, no
market-wide route exists; probed 2026-11-24) and is limited to 1,000/h and 10,000/day per key.
A full run over every listed stock, ETF, CW and future (~2,020 symbols) therefore spends about
2,020 requests across three hourly windows: the scheduled run starts at 06:00 VN and is done by
~08:05. The REST batch published ~20:00 already holds the next session's values. Re-runs only
fetch symbols without a row for the date, so the ingestor's start-up run for its own symbols
costs nothing once the morning run is done.
"""

import datetime
import logging
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Protocol

import psycopg

from gemtrade_data.adapters.base import SourceAuthError, SourceSymbolError, SourceUnavailable
from gemtrade_data.adapters.dnse_source import PRICE_UNIT, build_dnse_client
from gemtrade_data.config import Settings
from gemtrade_data.db.job_runs import JobOutcome, JobStatus
from gemtrade_data.marketdata.clock import VIETNAM_TZ, LiveClock, MarketClock
from gemtrade_data.realtime.dnse_budget import RequestBudget, secdef_budget
from gemtrade_data.realtime.reference_prices import InstrumentMeta, load_instruments

logger = logging.getLogger(__name__)

SOURCE_NAME = "dnse_secdef"
SECDEF_PATH = "/price/{symbol}/secdef"
BOARD = "G1"
SEEDED_KINDS = ("future", "cw", "etf", "stock")
# Futures and CW first: they have no ohlcv_1d fallback, so they gain most from a partial run.
KIND_PRIORITY = {kind: position for position, kind in enumerate(SEEDED_KINDS)}
EXCHANGE_PRIORITY = {"HOSE": 0, "HNX": 1, "UPCOM": 2}
FETCH_ATTEMPTS = 3
RETRY_BASE_S = 2.0
SECONDS_PER_HOUR = 3600
# Room left in each window for other secdef callers on the same key (e.g. manual checks).
SEED_SHARE = 0.9

SecdefRow = Mapping[str, object]
Sleep = Callable[[float], None]


@dataclass(frozen=True, slots=True)
class ReferenceRow:
    symbol: str
    ref: int
    ceil: int
    floor: int


class SecurityDefinitions(Protocol):
    def fetch(self, symbol: str) -> SecdefRow | None: ...


class SecdefClient(Protocol):
    def get_list(self, path: str, params: Mapping[str, str | int]) -> list[dict[str, object]]: ...


class DnseSecurityDefinitions:
    """One secdef request per symbol, paced by `budget`: when the hourly window is spent it
    sleeps until the next one instead of failing (blocking; run it off the event loop)."""

    def __init__(
        self,
        client: SecdefClient,
        *,
        budget: RequestBudget,
        clock: MarketClock,
        sleep: Sleep = time.sleep,
    ) -> None:
        self._client = client
        self._budget = budget
        self._clock = clock
        self._sleep = sleep
        self.requests = 0

    def fetch(self, symbol: str) -> SecdefRow | None:
        while not self._budget.try_acquire(SEED_SHARE):
            wait_s = _seconds_to_next_hour(self._clock.now())
            logger.info("secdef budget spent for this hour; waiting %.0f s", wait_s)
            self._sleep(wait_s)
        self.requests += 1
        rows = self._client.get_list(
            SECDEF_PATH.format(symbol=symbol), {"boardId": BOARD, "symbol": symbol}
        )
        return next((row for row in rows if row.get("symbol") == symbol), None)


def build_secdefs(settings: Settings) -> DnseSecurityDefinitions:
    clock = LiveClock()
    return DnseSecurityDefinitions(
        build_dnse_client(settings), budget=secdef_budget(clock), clock=clock
    )


def _seconds_to_next_hour(now: datetime.datetime) -> float:
    local = now.astimezone(VIETNAM_TZ)
    next_hour = local.replace(minute=0, second=0, microsecond=0) + datetime.timedelta(hours=1)
    return (next_hour - local).total_seconds()


def _scaled(value: object, meta: InstrumentMeta) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        return None
    try:
        price = Decimal(str(value)) * PRICE_UNIT[meta.kind] * Decimal(10) ** meta.price_scale  # type: ignore[index]  # kind checked by SEEDED_KINDS
    except InvalidOperation:
        return None
    if not price.is_finite():
        return None
    return int(price.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def reference_from_secdef(row: SecdefRow, meta: InstrumentMeta) -> ReferenceRow | None:
    """DNSE quotes stocks/CW in thousands of VND and futures in points (PRICE_UNIT), scaled
    to the instrument's `price_scale` like the ticks. None when the row is not usable."""
    ref = _scaled(row.get("basicPrice"), meta)
    ceil = _scaled(row.get("ceilingPrice"), meta)
    floor = _scaled(row.get("floorPrice"), meta)
    if ref is None or ceil is None or floor is None or ref <= 0 or not floor <= ref <= ceil:
        return None
    return ReferenceRow(meta.symbol, ref=ref, ceil=ceil, floor=floor)


def _candidates(
    conn: psycopg.Connection, trading_date: datetime.date, symbols: Sequence[str] | None
) -> list[InstrumentMeta]:
    seeded = {
        str(row[0])
        for row in conn.execute(
            "SELECT symbol FROM reference_prices WHERE trading_date = %s", (trading_date,)
        ).fetchall()
    }
    wanted = set(symbols) if symbols is not None else None
    metas = [
        meta
        for meta in load_instruments(conn).values()
        if meta.kind in KIND_PRIORITY
        and meta.status == "listed"
        and meta.symbol not in seeded
        and (wanted is None or meta.symbol in wanted)
    ]
    return sorted(
        metas,
        key=lambda meta: (
            KIND_PRIORITY[meta.kind],
            EXCHANGE_PRIORITY.get(meta.exchange, len(EXCHANGE_PRIORITY)),
            meta.symbol,
        ),
    )


def _upsert(conn: psycopg.Connection, row: ReferenceRow, trading_date: datetime.date) -> None:
    conn.execute(
        """
        INSERT INTO reference_prices (symbol, trading_date, ref, ceil, floor, source)
        VALUES (%s, %s, %s, %s, %s, %s)
        ON CONFLICT (symbol, trading_date) DO UPDATE SET
          ref = EXCLUDED.ref, ceil = EXCLUDED.ceil, floor = EXCLUDED.floor,
          source = EXCLUDED.source, updated_at = now()
        """,
        (row.symbol, trading_date, row.ref, row.ceil, row.floor, SOURCE_NAME),
    )


def _fetch_with_retry(source: SecurityDefinitions, symbol: str, sleep: Sleep) -> SecdefRow | None:
    for attempt in range(1, FETCH_ATTEMPTS + 1):
        try:
            return source.fetch(symbol)
        except SourceUnavailable as exc:
            if attempt == FETCH_ATTEMPTS:
                raise
            delay = RETRY_BASE_S * 2 ** (attempt - 1)
            logger.warning("secdef for %s unavailable (%s); retry in %.0f s", symbol, exc, delay)
            sleep(delay)
    raise AssertionError("unreachable: the last attempt returns or raises")


def seed_reference(
    conn: psycopg.Connection,
    source: SecurityDefinitions,
    *,
    trading_date: datetime.date,
    symbols: Sequence[str] | None = None,
    retry_sleep: Sleep = time.sleep,
) -> JobOutcome:
    """Fill `reference_prices` for `trading_date`; rows are committed as they arrive, so an
    interrupted run keeps its progress and a re-run only fetches what is missing. An
    unavailable answer (HTTP 429/5xx, network) is retried with backoff before the run stops."""
    candidates = _candidates(conn, trading_date, symbols)
    written = 0
    failed: list[str] = []
    stopped: str | None = None
    for meta in candidates:
        try:
            secdef = _fetch_with_retry(source, meta.symbol, retry_sleep)
        except SourceSymbolError as exc:
            logger.warning("secdef for %s refused (%s)", meta.symbol, exc)
            failed.append(meta.symbol)
            continue
        except (SourceUnavailable, SourceAuthError) as exc:
            stopped = f"{meta.symbol}: {exc}"
            logger.error("seed-reference stopped at %s (%s)", meta.symbol, exc)
            break
        row = reference_from_secdef(secdef, meta) if secdef is not None else None
        if row is None:
            failed.append(meta.symbol)
            continue
        _upsert(conn, row, trading_date)
        # Committed per row: the next request may sleep up to an hour for the quota, and the
        # processor reads the table meanwhile.
        conn.commit()
        written += 1
    conn.commit()
    requests = len(failed) + written + (1 if stopped else 0)
    status: JobStatus = "success"
    if failed or stopped is not None:
        status = "failed" if written == 0 else "partial"
    return JobOutcome(
        rows=written,
        status=status,
        detail={
            "trading_date": trading_date.isoformat(),
            "candidates": len(candidates),
            "requests": requests,
            "failed": failed,
            "stopped": stopped or "",
        },
    )

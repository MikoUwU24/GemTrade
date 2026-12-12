"""One cumulative snapshot per listed stock and Vietnam trading day (BR-125)."""

import logging
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import date

import psycopg

from gemtrade_data.adapters.base import SourceQuotaError, SourceSymbolError, SourceUnavailable
from gemtrade_data.adapters.dnse_source import build_dnse_client
from gemtrade_data.config import Settings
from gemtrade_data.contracts import ForeignFlow
from gemtrade_data.db.job_runs import JobOutcome, JobStatus
from gemtrade_data.marketdata.clock import LiveClock
from gemtrade_data.realtime.dnse_budget import (
    FOREIGN_HOURLY_LIMIT,
    BudgetExhaustedError,
    foreign_budget,
)
from gemtrade_data.realtime.dnse_foreign import fetch_foreign_day

ForeignFetch = Callable[[str, date], ForeignFlow | None]
BATCH_SIZE = 200
MAX_FAILURE_SAMPLES = 20
REQUEST_INTERVAL_SECONDS = 3600 / FOREIGN_HOURLY_LIMIT
JOB_NAME = "foreign_flows"
logger = logging.getLogger(__name__)


def build_foreign_fetch(
    settings: Settings,
    *,
    monotonic: Callable[[], float] = time.monotonic,
    wait: Callable[[float], None] = time.sleep,
) -> ForeignFetch:
    """Spread a full-market run over quota windows, including across backfill days."""
    client = build_dnse_client(settings)
    budget = foreign_budget(LiveClock())
    next_call = monotonic()

    def fetch(symbol: str, day: date) -> ForeignFlow | None:
        nonlocal next_call
        delay = next_call - monotonic()
        if delay > 0:
            wait(delay)
        if not budget.try_acquire():
            raise budget.refuse(symbol)
        next_call = monotonic() + REQUEST_INTERVAL_SECONDS
        return fetch_foreign_day(client, symbol, day)

    return fetch


def _listed_stocks(conn: psycopg.Connection, requested: Sequence[str] | None) -> list[str]:
    rows = conn.execute(
        "SELECT symbol FROM instruments WHERE market = 'vn' AND kind = 'stock'"
        " AND status = 'listed' AND exchange IN ('HOSE','HNX','UPCOM') ORDER BY symbol"
    ).fetchall()
    conn.commit()  # Do not keep a transaction open across paced requests.
    listed = [symbol for (symbol,) in rows]
    if requested is None:
        return listed
    missing = set(requested).difference(listed)
    if missing or not requested:
        raise ValueError(f"--symbols requires listed stocks; invalid: {sorted(missing)}")
    return list(dict.fromkeys(requested))


_UPSERT = """
INSERT INTO foreign_flows_daily
  (symbol, date, buy_volume, buy_value, sell_volume, sell_value, room_remaining)
SELECT symbol, %s, bought, buy_vnd, sold, sell_vnd, room
FROM unnest(%s::text[], %s::bigint[], %s::bigint[], %s::bigint[], %s::bigint[], %s::bigint[])
  AS totals(symbol, bought, buy_vnd, sold, sell_vnd, room)
ON CONFLICT (symbol, date) DO UPDATE SET
  buy_volume = excluded.buy_volume, buy_value = excluded.buy_value,
  sell_volume = excluded.sell_volume, sell_value = excluded.sell_value,
  room_remaining = excluded.room_remaining, source = excluded.source, ingested_at = now()
"""


def _save_batch(conn: psycopg.Connection, day: date, batch: list[ForeignFlow]) -> None:
    if not batch:
        return
    conn.execute(
        _UPSERT,
        (
            day,
            [row.symbol for row in batch],
            [row.buyVolume for row in batch],
            [row.buyValue for row in batch],
            [row.sellVolume for row in batch],
            [row.sellValue for row in batch],
            [row.roomRemaining.root if row.roomRemaining is not None else None for row in batch],
        ),
    )
    conn.commit()
    batch.clear()


@dataclass
class _Progress:
    rows: int = 0
    empty: int = 0
    failed: int = 0
    samples: list[str] = field(default_factory=list)
    resume: str | None = None

    def outcome(self) -> JobOutcome:
        status: JobStatus = "success"
        if self.resume:
            status = "partial"
        elif self.failed:
            status = "partial" if self.rows or self.empty else "failed"
        return JobOutcome(
            self.rows,
            status,
            {
                "empty": self.empty,
                "failed": self.failed,
                "failures": self.samples,
                "resume": self.resume,
            },
        )


def _resume_hint(
    days: Sequence[date], day_index: int, rest: Sequence[str], requested: Sequence[str] | None
) -> str:
    """Every unserved (symbol, day): the rest of this day, then any later days in the range."""
    hint = f"--date {days[day_index]} --symbols {','.join(rest)}"
    later = days[day_index + 1 :]
    if later:
        hint += f"; then --backfill-from {later[0]} --date {later[-1]}"
        if requested is not None:
            hint += f" --symbols {','.join(dict.fromkeys(requested))}"
    return hint


def _sync_dates(
    conn: psycopg.Connection,
    *,
    fetch: ForeignFetch,
    days: Sequence[date],
    symbols: Sequence[str] | None,
) -> JobOutcome:
    stocks = _listed_stocks(conn, symbols)
    progress = _Progress()
    for day_index, day in enumerate(days):
        batch: list[ForeignFlow] = []
        for index, symbol in enumerate(stocks):
            try:
                row = fetch(symbol, day)
            except (BudgetExhaustedError, SourceQuotaError) as exc:
                logger.warning("foreign flows stopped at %s %s: %s", day, symbol, exc)
                progress.resume = _resume_hint(days, day_index, stocks[index:], symbols)
                _save_batch(conn, day, batch)
                return progress.outcome()
            except (SourceUnavailable, SourceSymbolError):
                progress.failed += 1
                if len(progress.samples) < MAX_FAILURE_SAMPLES:
                    progress.samples.append(f"{day} {symbol}")
                continue
            if row is None:
                progress.empty += 1
                continue
            batch.append(row)
            progress.rows += 1
            if len(batch) == BATCH_SIZE:
                _save_batch(conn, day, batch)
        _save_batch(conn, day, batch)
    return progress.outcome()


def sync_foreign_flows(
    conn: psycopg.Connection,
    *,
    fetch: ForeignFetch,
    day: date,
    symbols: Sequence[str] | None = None,
) -> JobOutcome:
    row = conn.execute(
        "SELECT is_trading_day FROM trading_calendar WHERE market = 'vn' AND date = %s", (day,)
    ).fetchone()
    # A weekday holiday would spend ~1,500 requests on empty answers; an unknown day still runs.
    if row is not None and not row[0]:
        return JobOutcome(0, "success", {"skipped": "not_trading_day"})
    return _sync_dates(conn, fetch=fetch, days=[day], symbols=symbols)


def backfill_foreign_flows(
    conn: psycopg.Connection,
    *,
    fetch: ForeignFetch,
    start: date,
    end: date,
    symbols: Sequence[str] | None = None,
) -> JobOutcome:
    if start > end:
        raise ValueError("--backfill-from must not be after --date")
    rows = conn.execute(
        "SELECT date FROM trading_calendar"
        " WHERE market = 'vn' AND is_trading_day AND date BETWEEN %s AND %s"
        " ORDER BY date",
        (start, end),
    ).fetchall()
    return _sync_dates(conn, fetch=fetch, days=[day for (day,) in rows], symbols=symbols)

"""NAV of international competition accounts in their season's currency (F-31, BR-199).

The row dated D is the account after the market's session of D: the wallet plus every position at
its latest `ohlcv_1d` close with `date <= D`, in integer minor units. No FX rate is involved. A
competition account never has an external flow after it opens, so `twr_index` is NAV over the
initial cash on every day, the first one included (BR-93).

Balances are the current ones, as in `portfolio_nav`: a rerun after the next session has opened
would include its orders.
"""

from __future__ import annotations

import datetime
import logging
from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal

import psycopg

from gemtrade_data.db.job_runs import JobOutcome, JobStatus
from gemtrade_data.international.markets import market_info, notional_minor_units, quote_units
from gemtrade_data.jobs.portfolio_nav import (
    ZERO,
    PortfolioNavDateError,
    _load_latest_closes,
    _NavRow,
    _upsert_rows,
)
from gemtrade_data.jobs.season_standings import compute_season_standings

logger = logging.getLogger(__name__)

RecordJob = Callable[[psycopg.Connection, str, str, Callable[[], JobOutcome]], JobOutcome]

_LATEST_CLOSED_SESSION_SQL = """
SELECT max(date) FROM public.trading_calendar
WHERE market = %s AND is_trading_day AND closes_at <= %s
"""

_LATEST_SEASON_NAV_DATE_SQL = """
SELECT max(n.date) FROM public.portfolio_nav_daily n
JOIN public.paper_accounts a ON a.id = n.account_id
JOIN public.seasons s ON s.id = a.season_id
WHERE s.market = %s
"""

_ACCOUNTS_SQL = """
SELECT a.id::text, a.initial_cash, COALESCE(w.available + w.held, 0)
FROM public.paper_accounts a
JOIN public.seasons s ON s.id = a.season_id
LEFT JOIN public.wallet_balances w ON w.account_id = a.id AND w.currency = %s
WHERE s.market = %s
  AND a.status <> 'closed'
ORDER BY a.id
"""

_POSITIONS_SQL = """
SELECT account_id::text, symbol, qty_available + qty_held + qty_pending
FROM public.positions
WHERE account_id = ANY(%s::uuid[])
  AND qty_available + qty_held + qty_pending > 0
ORDER BY account_id, symbol
"""


@dataclass(frozen=True, slots=True)
class _SeasonAccount:
    account_id: str
    initial_cash: int
    cash: int


def latest_closed_session(
    conn: psycopg.Connection, market: str, now: datetime.datetime
) -> datetime.date | None:
    """Exchange-local date of the market's last session that has closed by `now`."""
    row = conn.execute(_LATEST_CLOSED_SESSION_SQL, (market, now)).fetchone()
    return row[0] if row is not None else None


def _ensure_not_before_latest_date(
    conn: psycopg.Connection, market: str, session_date: datetime.date
) -> None:
    row = conn.execute(_LATEST_SEASON_NAV_DATE_SQL, (market,)).fetchone()
    latest = row[0] if row is not None else None
    if isinstance(latest, datetime.date) and session_date < latest:
        raise PortfolioNavDateError(
            f"Cannot compute {market} season NAV for {session_date.isoformat()}: "
            f"latest stored date is {latest.isoformat()} and past balances are not kept."
        )


def _load_positions(
    conn: psycopg.Connection, account_ids: list[str]
) -> dict[str, list[tuple[str, int]]]:
    by_account: dict[str, list[tuple[str, int]]] = {}
    for account_id, symbol, quantity in conn.execute(_POSITIONS_SQL, (account_ids,)).fetchall():
        by_account.setdefault(str(account_id), []).append((str(symbol), int(quantity)))
    return by_account


def _market_value(positions: list[tuple[str, int]], closes: dict[str, int]) -> int:
    return sum(
        notional_minor_units(quantity, closes[symbol], quote_units(symbol).price_divisor, "down")
        for symbol, quantity in positions
    )


def compute_season_nav(
    conn: psycopg.Connection, *, market: str, session_date: datetime.date
) -> JobOutcome:
    """Write one `portfolio_nav_daily` row per open competition account of `market`."""
    _ensure_not_before_latest_date(conn, market, session_date)
    currency = market_info(market).currency
    accounts = [
        _SeasonAccount(str(account_id), int(initial_cash), int(cash))
        for account_id, initial_cash, cash in conn.execute(
            _ACCOUNTS_SQL, (currency, market)
        ).fetchall()
    ]
    positions = _load_positions(conn, [account.account_id for account in accounts])
    symbols = {symbol for items in positions.values() for symbol, _ in items}
    closes = _load_latest_closes(conn, symbols, session_date)

    rows: list[_NavRow] = []
    missing_all: set[str] = set()
    for account in accounts:
        held = positions.get(account.account_id, [])
        missing = sorted({symbol for symbol, _ in held if symbol not in closes})
        if missing:
            missing_all.update(missing)
            logger.warning(
                "season_nav: missing price for symbols=%s account_id=%s on %s; skipping account",
                missing,
                account.account_id,
                session_date,
            )
            continue
        market_value = _market_value(held, closes)
        nav = Decimal(account.cash + market_value)
        rows.append(
            _NavRow(
                account_id=account.account_id,
                date=session_date,
                cash=Decimal(account.cash),
                market_value=Decimal(market_value),
                nav=nav,
                net_flow=ZERO,
                twr_index=nav / account.initial_cash,
                currency=currency,
            )
        )

    _upsert_rows(conn, rows)
    status: JobStatus = "partial" if missing_all else "success"
    return JobOutcome(
        rows=len(rows),
        status=status,
        detail={"accounts": len(rows), "missingPrices": sorted(missing_all)},
    )


def run_market_seasons(
    conn: psycopg.Connection, *, market: str, now: datetime.datetime, record: RecordJob
) -> JobOutcome:
    """NAV then standings for the market's last closed session (BR-199).

    `record` runs and records one job (`run_job`, or Dagster's `run_recorded`).
    """
    session_date = latest_closed_session(conn, market, now)
    if session_date is None:
        raise ValueError(
            f"No closed {market} session before {now.isoformat()} in trading_calendar; "
            f"run `gemtrade-data build-calendar --market {market}`."
        )
    partition = session_date.isoformat()
    nav = record(
        conn,
        f"season_nav_{market}",
        partition,
        lambda: compute_season_nav(conn, market=market, session_date=session_date),
    )
    standings = record(
        conn,
        f"season_standings_{market}",
        partition,
        lambda: compute_season_standings(conn, session_date, market=market),
    )
    return JobOutcome(
        rows=standings.rows,
        status=nav.status if standings.status == "success" else standings.status,
        detail={"session": partition, "nav": nav.detail, "standings": standings.detail},
    )

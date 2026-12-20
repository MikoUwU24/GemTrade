"""Nightly personal international account NAV in USD cents and TWR index (F-31, BR-192, BR-198).

Competition accounts are valued in their season's currency by `season_nav` instead (BR-199).

The row dated D is the snapshot at D 00:00:00 UTC: FX uses the latest rate with `ts <= D 00:00`
and positions use the latest `ohlcv_1d` close with `date < D`, so a late rerun or backfill gives
the identical row. Rows are written with `currency = 'USD'`. Money is kept in integer
USD cents: wallets are converted with the latest `fx_rates` (exact Decimal math, ROUND_HALF_UP
to cents) and positions are valued at the latest `ohlcv_1d` close: `notional_minor_units` in the
symbol's wallet currency (LSE pence, TSE yen), then converted to USD cents rounding down.
FX exchanges (journals `fx_hold`/`fx_fill`/`fx_release`) only move money between wallets, so
they are never an external flow: `net_flow` is the initial cash on day one and 0 afterwards,
and `twr_index` reuses the BR-90 path in `portfolio_nav`.
"""

from __future__ import annotations

import datetime
import logging
from dataclasses import dataclass
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal, localcontext

import psycopg

from gemtrade_data.db.job_runs import JobOutcome, JobStatus
from gemtrade_data.international.markets import notional_minor_units, quote_units
from gemtrade_data.jobs.portfolio_nav import (
    ONE,
    TEN,
    ZERO,
    PortfolioNavDateError,
    _AccountRow,
    _compute_twr,
    _load_latest_closes,
    _load_prior_navs,
    _NavRow,
    _upsert_rows,
)

logger = logging.getLogger(__name__)

CURRENCY_USD = "USD"
USD_CENTS_PER_UNIT = Decimal("100")
FX_DECIMAL_PRECISION = 50
# Minor-unit digits per wallet currency (mirrors CURRENCY_MINOR_DIGITS in packages/contracts).
MINOR_DIGITS: dict[str, int] = {"USD": 2, "EUR": 2, "GBP": 2, "JPY": 0}

_LATEST_INTERNATIONAL_NAV_DATE_SQL = """
SELECT max(n.date) FROM public.portfolio_nav_daily n
JOIN public.paper_accounts a ON a.id = n.account_id
WHERE a.kind = 'international'
  AND a.purpose = 'personal'
"""

_ACCOUNTS_SQL = """
SELECT pa.id::text, pa.initial_cash
FROM public.paper_accounts pa
WHERE pa.kind = 'international'
  AND pa.purpose = 'personal'
  AND pa.status <> 'closed'
ORDER BY pa.id
"""

_WALLETS_SQL = """
SELECT account_id::text, currency, available + held AS total
FROM public.wallet_balances
WHERE account_id = ANY(%s::uuid[])
  AND available + held > 0
ORDER BY account_id, currency
"""

_POSITIONS_SQL = """
SELECT p.account_id::text,
       p.symbol,
       (p.qty_available + p.qty_held + p.qty_pending) AS total_qty
FROM public.positions p
JOIN public.instruments i ON i.symbol = p.symbol
WHERE p.account_id = ANY(%s::uuid[])
  AND i.market <> 'vn'
  AND (p.qty_available + p.qty_held + p.qty_pending) > 0
ORDER BY p.account_id, p.symbol
"""

_LATEST_FX_SQL = """
SELECT DISTINCT ON (pair) pair, rate
FROM public.fx_rates
WHERE ts <= %s
ORDER BY pair, ts DESC
"""

# Wallet currency -> (pair, True when the pair quotes USD per unit, False when units per USD).
_PAIR_FOR_CURRENCY: dict[str, tuple[str, bool]] = {
    "EUR": ("EURUSD", True),
    "GBP": ("GBPUSD", True),
    "JPY": ("USDJPY", False),
}


@dataclass(frozen=True, slots=True)
class _Position:
    symbol: str
    total_qty: int


def _to_usd_cents(
    currency: str, total_minor: int, rates: dict[str, Decimal], rounding: str
) -> int | None:
    if total_minor == 0:
        return 0
    if currency == CURRENCY_USD:
        return total_minor
    pair, quotes_usd_per_unit = _PAIR_FOR_CURRENCY[currency]
    rate = rates.get(pair)
    if rate is None:
        return None
    with localcontext() as ctx:
        ctx.prec = FX_DECIMAL_PRECISION
        major = Decimal(total_minor) / (TEN ** MINOR_DIGITS[currency])
        usd = major * rate if quotes_usd_per_unit else major / rate
        return int((usd * USD_CENTS_PER_UNIT).quantize(ONE, rounding=rounding))


def wallet_value_usd_cents(
    currency: str, total_minor: int, rates: dict[str, Decimal]
) -> int | None:
    """Convert wallet minor units to USD cents, half-up; None when the needed FX rate is missing."""
    return _to_usd_cents(currency, total_minor, rates, ROUND_HALF_UP)


def position_value_usd_cents(
    currency: str, notional_minor: int, rates: dict[str, Decimal]
) -> int | None:
    """A position's notional in USD cents, rounded down; None when the FX rate is missing."""
    return _to_usd_cents(currency, notional_minor, rates, ROUND_DOWN)


def _load_accounts(conn: psycopg.Connection) -> list[_AccountRow]:
    return [
        _AccountRow(
            account_id=str(account_id),
            kind="international",
            initial_cash=Decimal(initial_cash),
            cash=ZERO,
        )
        for account_id, initial_cash in conn.execute(_ACCOUNTS_SQL).fetchall()
    ]


def _load_wallets(
    conn: psycopg.Connection, account_ids: list[str]
) -> dict[str, list[tuple[str, int]]]:
    by_account: dict[str, list[tuple[str, int]]] = {}
    for account_id, currency, total in conn.execute(_WALLETS_SQL, (account_ids,)).fetchall():
        by_account.setdefault(str(account_id), []).append((str(currency), int(total)))
    return by_account


def _load_positions(conn: psycopg.Connection, account_ids: list[str]) -> dict[str, list[_Position]]:
    by_account: dict[str, list[_Position]] = {}
    for account_id, symbol, total_qty in conn.execute(_POSITIONS_SQL, (account_ids,)).fetchall():
        by_account.setdefault(str(account_id), []).append(_Position(str(symbol), int(total_qty)))
    return by_account


def _load_latest_fx(conn: psycopg.Connection, nav_date: datetime.date) -> dict[str, Decimal]:
    day_end = datetime.datetime.combine(nav_date, datetime.time.min, tzinfo=datetime.UTC)
    return {
        str(pair): Decimal(rate)
        for pair, rate in conn.execute(_LATEST_FX_SQL, (day_end,)).fetchall()
    }


def _ensure_not_before_latest_date(conn: psycopg.Connection, nav_date: datetime.date) -> None:
    row = conn.execute(_LATEST_INTERNATIONAL_NAV_DATE_SQL).fetchone()
    latest = row[0] if row is not None else None
    if isinstance(latest, datetime.date) and nav_date < latest:
        raise PortfolioNavDateError(
            f"Cannot compute international NAV for {nav_date.isoformat()}: "
            f"latest stored date is {latest.isoformat()}."
        )


def _value_wallets(
    account_id: str,
    wallets: list[tuple[str, int]],
    rates: dict[str, Decimal],
) -> tuple[int, list[str]]:
    total = 0
    missing: list[str] = []
    for currency, total_minor in wallets:
        cents = wallet_value_usd_cents(currency, total_minor, rates)
        if cents is None:
            missing.append(f"FX:{currency}")
            logger.warning(
                "international_nav: missing FX rate for currency=%s account_id=%s; "
                "skipping account",
                currency,
                account_id,
            )
            continue
        total += cents
    return total, missing


def _value_positions(
    account_id: str,
    positions: list[_Position],
    prices: tuple[dict[str, int], dict[str, Decimal]],
) -> tuple[int, list[str]]:
    closes, rates = prices
    total = 0
    missing: list[str] = []
    for position in positions:
        close = closes.get(position.symbol)
        if close is None:
            missing.append(position.symbol)
            logger.warning(
                "international_nav: missing price for symbol=%s account_id=%s; skipping account",
                position.symbol,
                account_id,
            )
            continue
        units = quote_units(position.symbol)
        currency = units.currency
        notional = notional_minor_units(position.total_qty, close, units.price_divisor, "down")
        cents = position_value_usd_cents(currency, notional, rates)
        if cents is None:
            missing.append(f"FX:{currency}")
            logger.warning(
                "international_nav: missing FX rate for currency=%s account_id=%s; "
                "skipping account",
                currency,
                account_id,
            )
            continue
        total += cents
    return total, missing


def compute_international_nav(conn: psycopg.Connection, nav_date: datetime.date) -> JobOutcome:
    """Write one USD `portfolio_nav_daily` row per active international account for `nav_date`."""
    _ensure_not_before_latest_date(conn, nav_date)
    accounts = _load_accounts(conn)
    if not accounts:
        return JobOutcome(rows=0, status="success", detail={"accounts": 0, "missingPrices": []})

    ids = [account.account_id for account in accounts]
    wallets = _load_wallets(conn, ids)
    positions = _load_positions(conn, ids)
    rates = _load_latest_fx(conn, nav_date)
    symbols = {pos.symbol for items in positions.values() for pos in items}
    closes = _load_latest_closes(conn, symbols, nav_date - datetime.timedelta(days=1))
    prior_navs = _load_prior_navs(conn, ids, nav_date)

    rows: list[_NavRow] = []
    missing_all: set[str] = set()
    skipped = 0
    for account in accounts:
        cash, missing_fx = _value_wallets(
            account.account_id, wallets.get(account.account_id, []), rates
        )
        market_value, missing_px = _value_positions(
            account.account_id, positions.get(account.account_id, []), (closes, rates)
        )
        missing = missing_fx + missing_px
        if missing:
            missing_all.update(missing)
            skipped += 1
            continue
        nav = Decimal(cash + market_value)
        prior = prior_navs.get(account.account_id)
        twr = _compute_twr(account, nav, prior)
        if twr is None:
            skipped += 1
            logger.warning(
                "international_nav: prior nav <= 0 for account_id=%s on %s; skipping account",
                account.account_id,
                nav_date,
            )
            continue
        net_flow, twr_index = twr
        rows.append(
            _NavRow(
                account_id=account.account_id,
                date=nav_date,
                cash=Decimal(cash),
                market_value=Decimal(market_value),
                nav=nav,
                net_flow=net_flow,
                twr_index=twr_index,
                currency=CURRENCY_USD,
            )
        )

    _upsert_rows(conn, rows)
    status: JobStatus = "partial" if skipped > 0 else "success"
    return JobOutcome(
        rows=len(rows),
        status=status,
        detail={"accounts": len(rows), "missingPrices": sorted(missing_all)},
    )

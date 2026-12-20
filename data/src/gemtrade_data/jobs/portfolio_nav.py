"""Nightly portfolio NAV snapshot and Time-Weighted Return (TWR) index (BR-90, P6.5).

Derivatives valuation ruling: `markFuturesToMarket` (`packages/trading-store/src/futures-mtm.ts`)
does NOT reset `futures_positions.avg_price`; it sets `last_settle_price = settle_price` and
posts daily MTM PnL into `futures_balances.cash`. Unrealized PnL therefore uses the same
formula as `marginSnapshot` (`packages/trading-core/src/futures.ts`):
    (close - COALESCE(last_settle_price, avg_price)) * net_qty * (multiplier / 10^price_scale)
which evaluates to 0 right after EOD MTM and captures any unsettled delta otherwise.
"""

from __future__ import annotations

import datetime
import logging
from dataclasses import dataclass
from decimal import Decimal

import psycopg

from gemtrade_data.db.job_runs import JobOutcome, JobStatus

logger = logging.getLogger(__name__)


class PortfolioNavDateError(ValueError):
    """Raised when trading_date is earlier than the latest stored portfolio_nav_daily date."""


CURRENCY_VND = "VND"
ZERO = Decimal("0")
ONE = Decimal("1")
TEN = Decimal("10")

_LATEST_NAV_DATE_SQL = """
SELECT max(n.date) FROM public.portfolio_nav_daily n
JOIN public.paper_accounts a ON a.id = n.account_id
WHERE a.kind IN ('base', 'derivatives')
"""

_ACCOUNTS_SQL = """
SELECT pa.id::text,
       pa.kind,
       pa.purpose,
       pa.initial_cash,
       COALESCE(cb.available, 0) + COALESCE(cb.held, 0) AS base_cash,
       COALESCE(fb.cash, 0) AS futures_cash
FROM public.paper_accounts pa
LEFT JOIN public.cash_balances cb ON cb.account_id = pa.id
LEFT JOIN public.futures_balances fb ON fb.account_id = pa.id
WHERE pa.status <> 'closed'
  AND pa.kind IN ('base', 'derivatives')
ORDER BY pa.id
"""

_BASE_POSITIONS_SQL = """
SELECT p.account_id::text,
       p.symbol,
       (p.qty_available + p.qty_held + p.qty_pending) AS total_qty,
       i.price_scale
FROM public.positions p
JOIN public.instruments i ON i.symbol = p.symbol
WHERE p.account_id = ANY(%s::uuid[])
  AND i.market = 'vn'
  AND (p.qty_available + p.qty_held + p.qty_pending) > 0
ORDER BY p.account_id, p.symbol
"""

_FUTURES_POSITIONS_SQL = """
SELECT fp.account_id::text,
       fp.symbol,
       fp.net_qty,
       fp.avg_price,
       fp.last_settle_price,
       i.price_scale,
       fd.multiplier
FROM public.futures_positions fp
JOIN public.instruments i ON i.symbol = fp.symbol
JOIN public.future_details fd ON fd.symbol = fp.symbol
WHERE fp.account_id = ANY(%s::uuid[])
  AND i.market = 'vn'
  AND fp.net_qty <> 0
ORDER BY fp.account_id, fp.symbol
"""

_LATEST_CLOSES_SQL = """
SELECT DISTINCT ON (symbol) symbol, close
FROM public.ohlcv_1d
WHERE symbol = ANY(%s)
  AND date <= %s
ORDER BY symbol, date DESC
"""

_PRIOR_NAV_SQL = """
SELECT DISTINCT ON (account_id) account_id::text, nav, twr_index
FROM public.portfolio_nav_daily
WHERE account_id = ANY(%s::uuid[])
  AND date < %s
ORDER BY account_id, date DESC
"""

_UPSERT_NAV_SQL = """
INSERT INTO public.portfolio_nav_daily (
    account_id, date, currency, cash, market_value, nav, net_flow, twr_index
)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (account_id, date) DO UPDATE SET
    currency = EXCLUDED.currency,
    cash = EXCLUDED.cash,
    market_value = EXCLUDED.market_value,
    nav = EXCLUDED.nav,
    net_flow = EXCLUDED.net_flow,
    twr_index = EXCLUDED.twr_index
"""


@dataclass(frozen=True, slots=True)
class _AccountRow:
    account_id: str
    kind: str
    initial_cash: Decimal
    cash: Decimal
    is_competition: bool = False


@dataclass(frozen=True, slots=True)
class _BasePosition:
    symbol: str
    total_qty: int
    price_scale: int


@dataclass(frozen=True, slots=True)
class _FuturesPosition:
    symbol: str
    net_qty: int
    avg_price: int
    last_settle_price: int | None
    price_scale: int
    multiplier: int


@dataclass(frozen=True, slots=True)
class _PriorNav:
    nav: Decimal
    twr_index: Decimal


@dataclass(frozen=True, slots=True)
class _NavRow:
    account_id: str
    date: datetime.date
    cash: Decimal
    market_value: Decimal
    nav: Decimal
    net_flow: Decimal
    twr_index: Decimal
    currency: str = CURRENCY_VND


def _load_accounts(conn: psycopg.Connection) -> list[_AccountRow]:
    rows = conn.execute(_ACCOUNTS_SQL).fetchall()
    result: list[_AccountRow] = []
    for account_id, kind, purpose, initial_cash, base_cash, futures_cash in rows:
        cash = Decimal(base_cash) if kind == "base" else Decimal(futures_cash)
        result.append(
            _AccountRow(
                account_id=str(account_id),
                kind=str(kind),
                initial_cash=Decimal(initial_cash),
                cash=cash,
                is_competition=purpose == "competition",
            )
        )
    return result


def _load_base_positions(
    conn: psycopg.Connection, account_ids: list[str]
) -> dict[str, list[_BasePosition]]:
    if not account_ids:
        return {}
    rows = conn.execute(_BASE_POSITIONS_SQL, (account_ids,)).fetchall()
    by_account: dict[str, list[_BasePosition]] = {}
    for account_id, symbol, total_qty, price_scale in rows:
        by_account.setdefault(str(account_id), []).append(
            _BasePosition(
                symbol=str(symbol),
                total_qty=int(total_qty),
                price_scale=int(price_scale),
            )
        )
    return by_account


def _load_futures_positions(
    conn: psycopg.Connection, account_ids: list[str]
) -> dict[str, list[_FuturesPosition]]:
    if not account_ids:
        return {}
    rows = conn.execute(_FUTURES_POSITIONS_SQL, (account_ids,)).fetchall()
    by_account: dict[str, list[_FuturesPosition]] = {}
    for (
        account_id,
        symbol,
        net_qty,
        avg_price,
        last_settle_price,
        price_scale,
        multiplier,
    ) in rows:
        by_account.setdefault(str(account_id), []).append(
            _FuturesPosition(
                symbol=str(symbol),
                net_qty=int(net_qty),
                avg_price=int(avg_price),
                last_settle_price=None if last_settle_price is None else int(last_settle_price),
                price_scale=int(price_scale),
                multiplier=int(multiplier),
            )
        )
    return by_account


def _load_latest_closes(
    conn: psycopg.Connection, symbols: set[str], trading_date: datetime.date
) -> dict[str, int]:
    if not symbols:
        return {}
    rows = conn.execute(_LATEST_CLOSES_SQL, (sorted(symbols), trading_date)).fetchall()
    return {str(symbol): int(close) for symbol, close in rows}


def _load_prior_navs(
    conn: psycopg.Connection, account_ids: list[str], trading_date: datetime.date
) -> dict[str, _PriorNav]:
    if not account_ids:
        return {}
    rows = conn.execute(_PRIOR_NAV_SQL, (account_ids, trading_date)).fetchall()
    return {
        str(account_id): _PriorNav(nav=Decimal(nav), twr_index=Decimal(twr_index))
        for account_id, nav, twr_index in rows
    }


def _value_base_positions(
    positions: list[_BasePosition], closes: dict[str, int]
) -> tuple[Decimal, list[str]]:
    market_value = ZERO
    missing: list[str] = []
    for pos in positions:
        close = closes.get(pos.symbol)
        if close is None:
            missing.append(pos.symbol)
            continue
        unit_price = Decimal(close) / (TEN**pos.price_scale)
        market_value += Decimal(pos.total_qty) * unit_price
    return market_value, missing


def _value_futures_positions(
    positions: list[_FuturesPosition], closes: dict[str, int]
) -> tuple[Decimal, list[str]]:
    unrealized_pnl = ZERO
    missing: list[str] = []
    for pos in positions:
        close = closes.get(pos.symbol)
        if close is None:
            missing.append(pos.symbol)
            continue
        ref_price = pos.last_settle_price if pos.last_settle_price is not None else pos.avg_price
        vnd_per_unit = Decimal(pos.multiplier) / (TEN**pos.price_scale)
        unrealized_pnl += Decimal(close - ref_price) * Decimal(pos.net_qty) * vnd_per_unit
    return unrealized_pnl, missing


def _compute_twr(
    account: _AccountRow, nav: Decimal, prior: _PriorNav | None
) -> tuple[Decimal, Decimal] | None:
    if prior is None:
        # A player who registers after the last batch before the season starts gets the first NAV
        # row on the first competition day, whose result must count (BR-93).
        first_index = nav / account.initial_cash if account.is_competition else ONE
        return account.initial_cash, first_index
    if prior.nav <= ZERO:
        return None
    net_flow = ZERO
    twr_index = prior.twr_index * (nav - net_flow) / prior.nav
    return net_flow, twr_index


def _upsert_rows(conn: psycopg.Connection, rows: list[_NavRow]) -> None:
    if not rows:
        return
    with conn.cursor() as cur:
        cur.executemany(
            _UPSERT_NAV_SQL,
            [
                (
                    row.account_id,
                    row.date,
                    row.currency,
                    row.cash,
                    row.market_value,
                    row.nav,
                    row.net_flow,
                    row.twr_index,
                )
                for row in rows
            ],
        )


def _ensure_not_before_latest_date(conn: psycopg.Connection, trading_date: datetime.date) -> None:
    row = conn.execute(_LATEST_NAV_DATE_SQL).fetchone()
    latest_date = row[0] if row is not None else None
    if isinstance(latest_date, datetime.date) and trading_date < latest_date:
        raise PortfolioNavDateError(
            f"Cannot compute portfolio NAV for {trading_date.isoformat()}: "
            f"latest stored date is {latest_date.isoformat()} "
            "(không giữ lịch sử vị thế; chỉ tính được cho ngày >= ngày lớn nhất đã có)."
        )


def compute_portfolio_nav(conn: psycopg.Connection, trading_date: datetime.date) -> JobOutcome:
    """Snapshot daily cash, market value, NAV, net_flow and TWR index for active accounts."""
    _ensure_not_before_latest_date(conn, trading_date)
    accounts = _load_accounts(conn)
    if not accounts:
        return JobOutcome(rows=0, status="success", detail={"accounts": 0, "missingPrices": []})

    base_ids = [acc.account_id for acc in accounts if acc.kind == "base"]
    deriv_ids = [acc.account_id for acc in accounts if acc.kind == "derivatives"]
    all_ids = [acc.account_id for acc in accounts]

    base_positions = _load_base_positions(conn, base_ids)
    futures_positions = _load_futures_positions(conn, deriv_ids)
    held_symbols = {pos.symbol for items in base_positions.values() for pos in items} | {
        pos.symbol for items in futures_positions.values() for pos in items
    }
    closes = _load_latest_closes(conn, held_symbols, trading_date)
    prior_navs = _load_prior_navs(conn, all_ids, trading_date)

    nav_rows: list[_NavRow] = []
    missing_prices: set[str] = set()
    skipped_accounts = 0

    for account in accounts:
        if account.kind == "base":
            market_value, missing = _value_base_positions(
                base_positions.get(account.account_id, []), closes
            )
        else:
            market_value, missing = _value_futures_positions(
                futures_positions.get(account.account_id, []), closes
            )

        if missing:
            missing_prices.update(missing)
            skipped_accounts += 1
            for symbol in missing:
                logger.warning(
                    "portfolio_nav: missing price for symbol=%s account_id=%s on %s; "
                    "skipping account",
                    symbol,
                    account.account_id,
                    trading_date,
                )
            continue

        nav = account.cash + market_value
        prior = prior_navs.get(account.account_id)
        twr_result = _compute_twr(account, nav, prior)
        if twr_result is None:
            skipped_accounts += 1
            logger.warning(
                "portfolio_nav: prior nav=%s <= 0 for account_id=%s on %s; skipping account",
                prior.nav if prior is not None else None,
                account.account_id,
                trading_date,
            )
            continue

        net_flow, twr_index = twr_result
        nav_rows.append(
            _NavRow(
                account_id=account.account_id,
                date=trading_date,
                cash=account.cash,
                market_value=market_value,
                nav=nav,
                net_flow=net_flow,
                twr_index=twr_index,
            )
        )

    _upsert_rows(conn, nav_rows)
    sorted_missing = sorted(missing_prices)
    status: JobStatus = "partial" if (sorted_missing or skipped_accounts > 0) else "success"
    return JobOutcome(
        rows=len(nav_rows),
        status=status,
        detail={"accounts": len(nav_rows), "missingPrices": sorted_missing},
    )

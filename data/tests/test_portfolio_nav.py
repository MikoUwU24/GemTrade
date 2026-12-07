"""Postgres integration tests for nightly portfolio_nav_daily and TWR index (BR-90, P6.5)."""

from __future__ import annotations

import datetime
import logging
import os
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from decimal import Decimal

import psycopg
import pytest
from dagster import Failure, build_asset_context

from gemtrade_data import cli
from gemtrade_data.db.repo import upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.jobs.portfolio_nav import PortfolioNavDateError, compute_portfolio_nav
from gemtrade_data.marketdata.clock import VIETNAM_TZ
from gemtrade_data.orchestration.assets import portfolio_nav as portfolio_nav_asset

DAY_1 = datetime.date(2030, 5, 6)
DAY_2 = datetime.date(2030, 5, 7)
DAY_3 = datetime.date(2030, 5, 8)
CREATED_AT = datetime.datetime(2030, 5, 1, 9, 0, tzinfo=VIETNAM_TZ)

SYM_EQ = "NAVEQ"
SYM_PENDING = "NAVPEND"
SYM_SUSP = "NAVSUSP"
SYM_NOPX = "NAVNOPX"
SYM_FUT = "NAVFUT1"
SYM_IDX = "NAVIDX"
ALL_SYMBOLS = (SYM_EQ, SYM_PENDING, SYM_SUSP, SYM_NOPX, SYM_FUT, SYM_IDX)
SYSTEM_ACCOUNT_ID = "00000000-0000-0000-0000-000000000000"


@pytest.fixture
def nav_env(db_conn: psycopg.Connection) -> Iterator[tuple[psycopg.Connection, str]]:
    """Create an isolated test user and clean up all test rows in finally."""
    user_id = str(uuid.uuid4())
    email = f"nav-{user_id}@example.com"
    db_conn.execute(
        "DELETE FROM portfolio_nav_daily WHERE date IN (%s, %s, %s)",
        (DAY_1, DAY_2, DAY_3),
    )
    db_conn.execute(
        "INSERT INTO users"
        " (id, email, password_hash, nickname, terms_accepted_at, email_verified_at)"
        " VALUES (%s, %s, 'hash', %s, %s, %s)",
        (user_id, email, f"nav-{user_id[:8]}", CREATED_AT, CREATED_AT),
    )
    db_conn.commit()
    try:
        yield db_conn, user_id
    finally:
        db_conn.rollback()
        db_conn.execute(
            "DELETE FROM portfolio_nav_daily WHERE date IN (%s, %s, %s)",
            (DAY_1, DAY_2, DAY_3),
        )
        db_conn.execute("DELETE FROM seasons WHERE created_by = %s", (user_id,))
        db_conn.execute("DELETE FROM users WHERE id = %s", (user_id,))
        db_conn.execute("DELETE FROM future_details WHERE symbol = ANY(%s)", (list(ALL_SYMBOLS),))
        db_conn.execute("DELETE FROM ohlcv_1d WHERE symbol = ANY(%s)", (list(ALL_SYMBOLS),))
        db_conn.execute("DELETE FROM instruments WHERE symbol = ANY(%s)", (list(ALL_SYMBOLS),))
        db_conn.commit()


def _seed_stock(conn: psycopg.Connection, symbol: str) -> None:
    upsert_instruments(conn, [InstrumentInfo(symbol, "HOSE", f"{symbol} Corp", "stock", 0)])
    conn.commit()


def _seed_future(conn: psycopg.Connection, symbol: str, *, multiplier: int = 100_000) -> None:
    upsert_instruments(
        conn,
        [
            InstrumentInfo(SYM_IDX, "INDEX", "NAV Index", "index", 2),
            InstrumentInfo(symbol, "HNX", f"{symbol} Future", "future", 1),
        ],
    )
    conn.execute(
        """
        INSERT INTO future_details
            (symbol, underlying_index, contract_month, last_trading_date, multiplier)
        VALUES (%s, %s, '2030-06-01', '2030-06-20', %s)
        ON CONFLICT (symbol) DO UPDATE SET multiplier = EXCLUDED.multiplier
        """,
        (symbol, SYM_IDX, multiplier),
    )
    conn.commit()


def _seed_bar(conn: psycopg.Connection, symbol: str, day: datetime.date, close: int) -> None:
    bar = DailyBar(
        symbol=symbol,
        date=day,
        open=close,
        high=close,
        low=close,
        close=close,
        volume=100,
        source="test",
    )
    upsert_daily_bars(conn, [bar])
    conn.commit()


def _create_account(
    conn: psycopg.Connection,
    user_id: str,
    *,
    kind: str = "base",
    status: str = "active",
    period_no: int = 1,
    initial_cash: int = 100_000_000,
    purpose: str = "personal",
) -> str:
    account_id = str(uuid.uuid4())
    closed_at = CREATED_AT if status == "closed" else None
    season_id: str | None = None
    if purpose == "competition":
        season_id = str(uuid.uuid4())
        conn.execute(
            """
            INSERT INTO seasons
                (id, name, starts_on, ends_on, account_kind, initial_cash, created_by)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            """,
            (season_id, f"NAV Test {season_id[:8]}", DAY_1, DAY_3, kind, initial_cash, user_id),
        )
    conn.execute(
        """
        INSERT INTO paper_accounts
            (id, user_id, kind, purpose, season_id, period_no, initial_cash, status, closed_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
        """,
        (account_id, user_id, kind, purpose, season_id, period_no, initial_cash, status, closed_at),
    )
    conn.commit()
    return account_id


def _set_base_cash(
    conn: psycopg.Connection, account_id: str, *, available: int, held: int = 0
) -> None:
    conn.execute(
        """
        INSERT INTO cash_balances (account_id, available, held)
        VALUES (%s, %s, %s)
        ON CONFLICT (account_id) DO UPDATE SET available = EXCLUDED.available, held = EXCLUDED.held
        """,
        (account_id, available, held),
    )
    conn.commit()


def _set_base_position(
    conn: psycopg.Connection,
    account_id: str,
    symbol: str,
    *,
    available: int = 0,
    held: int = 0,
    pending: int = 0,
    avg_cost: int = 10_000,
) -> None:
    conn.execute(
        """
        INSERT INTO positions (account_id, symbol, qty_available, qty_held, qty_pending, avg_cost)
        VALUES (%s, %s, %s, %s, %s, %s)
        ON CONFLICT (account_id, symbol) DO UPDATE SET
            qty_available = EXCLUDED.qty_available,
            qty_held = EXCLUDED.qty_held,
            qty_pending = EXCLUDED.qty_pending,
            avg_cost = EXCLUDED.avg_cost
        """,
        (account_id, symbol, available, held, pending, avg_cost),
    )
    conn.commit()


def _set_futures_state(
    conn: psycopg.Connection,
    account_id: str,
    *,
    cash: int,
    symbol: str | None = None,
    net_qty: int = 0,
    avg_price: int = 0,
    last_settle_price: int | None = None,
) -> None:
    conn.execute(
        """
        INSERT INTO futures_balances (account_id, cash)
        VALUES (%s, %s)
        ON CONFLICT (account_id) DO UPDATE SET cash = EXCLUDED.cash
        """,
        (account_id, cash),
    )
    if symbol is not None:
        conn.execute(
            """
            INSERT INTO futures_positions
                (account_id, symbol, net_qty, avg_price, last_settle_price)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (account_id, symbol) DO UPDATE SET
                net_qty = EXCLUDED.net_qty,
                avg_price = EXCLUDED.avg_price,
                last_settle_price = EXCLUDED.last_settle_price
            """,
            (account_id, symbol, net_qty, avg_price, last_settle_price),
        )
    conn.commit()


def _fetch_nav_rows(
    conn: psycopg.Connection, account_id: str
) -> list[tuple[datetime.date, str, Decimal, Decimal, Decimal, Decimal, Decimal]]:
    rows = conn.execute(
        """
        SELECT date, currency, cash, market_value, nav, net_flow, twr_index
        FROM public.portfolio_nav_daily
        WHERE account_id = %s
        ORDER BY date ASC
        """,
        (account_id,),
    ).fetchall()
    return [
        (r[0], str(r[1]), Decimal(r[2]), Decimal(r[3]), Decimal(r[4]), Decimal(r[5]), Decimal(r[6]))
        for r in rows
    ]


@pytest.mark.db
def test_new_account_day1_and_day2_ten_percent_gain_twr(
    nav_env: tuple[psycopg.Connection, str],
) -> None:
    """Day 1: net_flow = initial_cash, twr_index = 1.
    Day 2: 100%-invested equity rises 10% -> twr_index = 1.1 (hand-calculated).
    """
    conn, user_id = nav_env
    _seed_stock(conn, SYM_EQ)
    _seed_bar(conn, SYM_EQ, DAY_1, 50_000)
    _seed_bar(conn, SYM_EQ, DAY_2, 55_000)

    initial_cash = 100_000_000
    account_id = _create_account(conn, user_id, initial_cash=initial_cash)
    _set_base_cash(conn, account_id, available=0, held=0)
    _set_base_position(conn, account_id, SYM_EQ, available=2_000, avg_cost=50_000)

    out1 = compute_portfolio_nav(conn, DAY_1)
    assert out1.status == "success"
    assert out1.detail["missingPrices"] == []

    out2 = compute_portfolio_nav(conn, DAY_2)
    assert out2.status == "success"
    assert out2.detail["missingPrices"] == []

    rows = _fetch_nav_rows(conn, account_id)
    assert len(rows) == 2

    day1, cur1, cash1, mv1, nav1, flow1, twr1 = rows[0]
    assert (day1, cur1) == (DAY_1, "VND")
    assert cash1 == Decimal("0")
    assert mv1 == Decimal("100000000")
    assert nav1 == Decimal("100000000")
    assert flow1 == Decimal(initial_cash)
    assert twr1 == Decimal("1")

    day2, cur2, cash2, mv2, nav2, flow2, twr2 = rows[1]
    assert (day2, cur2) == (DAY_2, "VND")
    assert cash2 == Decimal("0")
    assert mv2 == Decimal("110000000")
    assert nav2 == Decimal("110000000")
    assert flow2 == Decimal("0")
    assert twr2 == Decimal("1.1")


@pytest.mark.db
def test_cash_dividend_increases_nav_and_twr(
    nav_env: tuple[psycopg.Connection, str],
) -> None:
    """Cash dividend increases cash with net_flow = 0 -> NAV and TWR both increase."""
    conn, user_id = nav_env
    _seed_stock(conn, SYM_EQ)
    _seed_bar(conn, SYM_EQ, DAY_1, 50_000)
    _seed_bar(conn, SYM_EQ, DAY_2, 50_000)

    account_id = _create_account(conn, user_id, initial_cash=100_000_000)
    _set_base_cash(conn, account_id, available=0, held=0)
    _set_base_position(conn, account_id, SYM_EQ, available=2_000, avg_cost=50_000)

    compute_portfolio_nav(conn, DAY_1)

    # Cash dividend of 5,000,000 VND credited to cash_balances.available on DAY_2.
    _set_base_cash(conn, account_id, available=5_000_000, held=0)
    compute_portfolio_nav(conn, DAY_2)

    rows = _fetch_nav_rows(conn, account_id)
    assert len(rows) == 2
    _, _, cash2, mv2, nav2, flow2, twr2 = rows[1]
    assert cash2 == Decimal("5000000")
    assert mv2 == Decimal("100000000")
    assert nav2 == Decimal("105000000")
    assert flow2 == Decimal("0")
    assert twr2 == Decimal("1.05")


@pytest.mark.db
def test_qty_pending_and_held_included_in_market_value_and_nav(
    nav_env: tuple[psycopg.Connection, str],
) -> None:
    """qty_available + qty_held + qty_pending are all valued in market_value and NAV."""
    conn, user_id = nav_env
    _seed_stock(conn, SYM_PENDING)
    _seed_bar(conn, SYM_PENDING, DAY_1, 20_000)

    account_id = _create_account(conn, user_id, initial_cash=50_000_000)
    _set_base_cash(conn, account_id, available=10_000_000, held=5_000_000)
    _set_base_position(conn, account_id, SYM_PENDING, available=100, held=200, pending=700)

    compute_portfolio_nav(conn, DAY_1)

    rows = _fetch_nav_rows(conn, account_id)
    assert len(rows) == 1
    _, _, cash, mv, nav, _, _ = rows[0]
    assert cash == Decimal("15000000")
    # (100 + 200 + 700) * 20,000 = 20,000,000
    assert mv == Decimal("20000000")
    assert nav == Decimal("35000000")


@pytest.mark.db
def test_closed_and_system_accounts_ignored(
    nav_env: tuple[psycopg.Connection, str],
) -> None:
    """Closed accounts receive no new NAV row and system account is never recorded."""
    conn, user_id = nav_env
    closed_id = _create_account(conn, user_id, status="closed", initial_cash=100_000_000)
    _set_base_cash(conn, closed_id, available=100_000_000)

    compute_portfolio_nav(conn, DAY_1)

    assert _fetch_nav_rows(conn, closed_id) == []
    assert _fetch_nav_rows(conn, SYSTEM_ACCOUNT_ID) == []


@pytest.mark.db
def test_reset_account_starts_fresh_series_on_new_account_id(
    nav_env: tuple[psycopg.Connection, str],
) -> None:
    """Reset closes period 1 and opens period 2 with a new account_id -> fresh twr_index = 1."""
    conn, user_id = nav_env
    _seed_stock(conn, SYM_EQ)
    _seed_bar(conn, SYM_EQ, DAY_1, 50_000)
    _seed_bar(conn, SYM_EQ, DAY_2, 60_000)

    acc1 = _create_account(conn, user_id, period_no=1, status="active", initial_cash=100_000_000)
    _set_base_cash(conn, acc1, available=0)
    _set_base_position(conn, acc1, SYM_EQ, available=2_000)
    compute_portfolio_nav(conn, DAY_1)

    # Simulate reset: close acc1, create acc2 (period_no = 2)
    conn.execute(
        "UPDATE paper_accounts SET status = 'closed', closed_at = %s WHERE id = %s",
        (CREATED_AT, acc1),
    )
    acc2 = _create_account(conn, user_id, period_no=2, status="active", initial_cash=200_000_000)
    _set_base_cash(conn, acc2, available=200_000_000)

    compute_portfolio_nav(conn, DAY_2)

    rows_acc1 = _fetch_nav_rows(conn, acc1)
    rows_acc2 = _fetch_nav_rows(conn, acc2)
    assert len(rows_acc1) == 1
    assert rows_acc1[0][0] == DAY_1

    assert len(rows_acc2) == 1
    day2, _, cash2, mv2, nav2, flow2, twr2 = rows_acc2[0]
    assert day2 == DAY_2
    assert cash2 == Decimal("200000000")
    assert mv2 == Decimal("0")
    assert nav2 == Decimal("200000000")
    assert flow2 == Decimal("200000000")
    assert twr2 == Decimal("1")


@pytest.mark.db
def test_rerun_same_date_is_idempotent_upsert(
    nav_env: tuple[psycopg.Connection, str],
) -> None:
    """Running compute_portfolio_nav twice for the same date keeps 1 row and same twr_index."""
    conn, user_id = nav_env
    _seed_stock(conn, SYM_EQ)
    _seed_bar(conn, SYM_EQ, DAY_1, 50_000)
    _seed_bar(conn, SYM_EQ, DAY_2, 55_000)

    account_id = _create_account(conn, user_id, initial_cash=100_000_000)
    _set_base_cash(conn, account_id, available=0)
    _set_base_position(conn, account_id, SYM_EQ, available=2_000)

    compute_portfolio_nav(conn, DAY_1)
    compute_portfolio_nav(conn, DAY_2)
    compute_portfolio_nav(conn, DAY_2)

    rows = _fetch_nav_rows(conn, account_id)
    assert len(rows) == 2
    assert rows[1][0] == DAY_2
    assert rows[1][6] == Decimal("1.1")


@pytest.mark.db
def test_suspended_stock_uses_prior_close_and_missing_price_returns_partial(
    nav_env: tuple[psycopg.Connection, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Suspended stock with prior close <= trading_date uses fallback close;
    symbol with no price at all goes to missingPrices, logs warning, skips account, returns partial.
    """
    conn, user_id = nav_env
    _seed_stock(conn, SYM_SUSP)
    _seed_stock(conn, SYM_NOPX)
    # SYM_SUSP only has a bar on DAY_1 (suspended on DAY_2); SYM_NOPX has no bars at all.
    _seed_bar(conn, SYM_SUSP, DAY_1, 30_000)

    acc_susp = _create_account(conn, user_id, purpose="personal", initial_cash=100_000_000)
    _set_base_cash(conn, acc_susp, available=40_000_000)
    _set_base_position(conn, acc_susp, SYM_SUSP, available=2_000)

    acc_nopx = _create_account(conn, user_id, purpose="competition", initial_cash=100_000_000)
    _set_base_cash(conn, acc_nopx, available=50_000_000)
    _set_base_position(conn, acc_nopx, SYM_NOPX, available=1_000)

    with caplog.at_level(logging.WARNING):
        outcome = compute_portfolio_nav(conn, DAY_2)

    assert outcome.status == "partial"
    assert outcome.detail["missingPrices"] == [SYM_NOPX]
    assert any(
        SYM_NOPX in record.getMessage() and acc_nopx in record.getMessage()
        for record in caplog.records
    )

    # Suspended account succeeded using DAY_1 close (30,000 * 2,000 = 60,000,000).
    susp_rows = _fetch_nav_rows(conn, acc_susp)
    assert len(susp_rows) == 1
    assert susp_rows[0][3] == Decimal("60000000")
    assert susp_rows[0][4] == Decimal("100000000")

    # Missing-price account was skipped (no corrupted row written).
    assert _fetch_nav_rows(conn, acc_nopx) == []


@pytest.mark.db
def test_derivatives_account_after_mtm_and_with_unsettled_move(
    nav_env: tuple[psycopg.Connection, str],
) -> None:
    """Derivatives account: after MTM (last_settle_price == close), market_value = 0;
    if close differs from COALESCE(last_settle_price, avg_price), unrealized PnL uses
    vndPerPriceUnit.
    """
    conn, user_id = nav_env
    _seed_future(conn, SYM_FUT, multiplier=100_000)  # price_scale=1 -> vndPerPriceUnit=10,000
    _seed_bar(conn, SYM_FUT, DAY_1, 13_500)  # 1350.0 pts
    _seed_bar(conn, SYM_FUT, DAY_2, 13_550)  # 1355.0 pts (+5.0 pts = +500,000 VND per contract)

    acc_deriv = _create_account(conn, user_id, kind="derivatives", initial_cash=100_000_000)
    # Day 1: MTM already ran and settled at 13,500; cash reflects settled PnL (102,000,000).
    _set_futures_state(
        conn,
        acc_deriv,
        cash=102_000_000,
        symbol=SYM_FUT,
        net_qty=2,
        avg_price=13_400,
        last_settle_price=13_500,
    )
    out1 = compute_portfolio_nav(conn, DAY_1)
    assert out1.status == "success"

    # Day 2: close moved to 13,550 while last_settle_price is still 13,500 (e.g. unsettled)
    # unrealized PnL = (13550 - 13500) * 2 * 10,000 = +1,000,000 VND.
    out2 = compute_portfolio_nav(conn, DAY_2)
    assert out2.status == "success"

    rows = _fetch_nav_rows(conn, acc_deriv)
    assert len(rows) == 2
    # Day 1: market_value = 0, nav = cash = 102,000,000, twr = 1
    assert rows[0][2] == Decimal("102000000")
    assert rows[0][3] == Decimal("0")
    assert rows[0][4] == Decimal("102000000")
    assert rows[0][6] == Decimal("1")

    # Day 2: market_value = 1,000,000, nav = 103,000,000
    assert rows[1][2] == Decimal("102000000")
    assert rows[1][3] == Decimal("1000000")
    assert rows[1][4] == Decimal("103000000")
    assert rows[1][6] == Decimal("103000000") / Decimal("102000000")


@pytest.mark.db
def test_non_positive_prior_nav_guards_and_returns_partial(
    nav_env: tuple[psycopg.Connection, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """When prior day NAV <= 0 (e.g. insolvent derivatives account), do not divide by zero or
    silently default: log warning, skip writing day 2, and return partial.
    """
    conn, user_id = nav_env
    acc_insolvent = _create_account(
        conn, user_id, kind="derivatives", status="frozen", initial_cash=10_000_000
    )
    _set_futures_state(conn, acc_insolvent, cash=-500_000)

    out1 = compute_portfolio_nav(conn, DAY_1)
    assert out1.status == "success"

    with caplog.at_level(logging.WARNING):
        out2 = compute_portfolio_nav(conn, DAY_2)

    assert out2.status == "partial"
    assert any(acc_insolvent in record.getMessage() for record in caplog.records)
    rows = _fetch_nav_rows(conn, acc_insolvent)
    assert len(rows) == 1
    assert rows[0][0] == DAY_1


def test_cli_portfolio_nav_parses_date() -> None:
    from gemtrade_data.cli import _parse_args

    args = _parse_args(["portfolio-nav", "--date", "2030-05-06"])
    assert args.command == "portfolio-nav"
    assert args.date == DAY_1

    args_default = _parse_args(["portfolio-nav"])
    assert args_default.command == "portfolio-nav"
    assert args_default.date is None


@pytest.mark.db
def test_refuses_date_before_latest_stored_and_allows_same_or_later(
    nav_env: tuple[psycopg.Connection, str],
) -> None:
    """Ruling 2: when NAV exists up to day D, D (re-run) and D+1 are allowed;
    D-1 raises PortfolioNavDateError (subclass of ValueError) and writes no row.
    """
    conn, user_id = nav_env
    _seed_stock(conn, SYM_EQ)
    _seed_bar(conn, SYM_EQ, DAY_1, 48_000)
    _seed_bar(conn, SYM_EQ, DAY_2, 50_000)
    _seed_bar(conn, SYM_EQ, DAY_3, 55_000)

    account_id = _create_account(conn, user_id, initial_cash=100_000_000)
    _set_base_cash(conn, account_id, available=0)
    _set_base_position(conn, account_id, SYM_EQ, available=2_000, avg_cost=50_000)

    # Seed NAV for D = DAY_2.
    out_d = compute_portfolio_nav(conn, DAY_2)
    assert out_d.status == "success"

    # Re-running D = DAY_2 is allowed.
    out_d_rerun = compute_portfolio_nav(conn, DAY_2)
    assert out_d_rerun.status == "success"

    # Running D-1 = DAY_1 must fail without writing any row.
    with pytest.raises(PortfolioNavDateError) as exc_info:
        compute_portfolio_nav(conn, DAY_1)
    assert isinstance(exc_info.value, ValueError)
    assert "không giữ lịch sử vị thế" in str(exc_info.value)
    assert [row[0] for row in _fetch_nav_rows(conn, account_id)] == [DAY_2]

    # Running D+1 = DAY_3 is allowed.
    out_next = compute_portfolio_nav(conn, DAY_3)
    assert out_next.status == "success"
    assert [row[0] for row in _fetch_nav_rows(conn, account_id)] == [DAY_2, DAY_3]


@pytest.mark.db
def test_cli_portfolio_nav_refuses_date_before_latest(
    nav_env: tuple[psycopg.Connection, str],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """CLI exits non-zero with a clear message when --date < max(date) in portfolio_nav_daily."""
    conn, user_id = nav_env
    _seed_stock(conn, SYM_EQ)
    _seed_bar(conn, SYM_EQ, DAY_1, 48_000)
    _seed_bar(conn, SYM_EQ, DAY_2, 50_000)

    account_id = _create_account(conn, user_id, initial_cash=100_000_000)
    _set_base_cash(conn, account_id, available=0)
    _set_base_position(conn, account_id, SYM_EQ, available=2_000, avg_cost=50_000)

    compute_portfolio_nav(conn, DAY_2)
    conn.commit()

    test_db_url = os.environ.get(
        "TEST_DATABASE_URL",
        "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable",
    )
    monkeypatch.setenv("DATABASE_URL", test_db_url)
    try:
        exit_code = cli.main(["portfolio-nav", "--date", DAY_1.isoformat()])
        captured = capsys.readouterr()

        assert exit_code != 0
        assert "không giữ lịch sử vị thế" in captured.err
        assert [row[0] for row in _fetch_nav_rows(conn, account_id)] == [DAY_2]

        job_row = conn.execute(
            "SELECT status, error FROM job_runs"
            " WHERE job = 'portfolio_nav' AND partition = %s"
            " ORDER BY id DESC LIMIT 1",
            (DAY_1.isoformat(),),
        ).fetchone()
        assert job_row is not None
        assert job_row[0] == "failed"
        assert "không giữ lịch sử vị thế" in str(job_row[1])
    finally:
        conn.rollback()
        conn.execute(
            "DELETE FROM job_runs WHERE job = 'portfolio_nav' AND partition = %s",
            (DAY_1.isoformat(),),
        )
        conn.commit()


@pytest.mark.db
def test_dagster_portfolio_nav_asset_reports_failed_for_older_date(
    nav_env: tuple[psycopg.Connection, str],
) -> None:
    """Dagster portfolio_nav asset raises Failure and records failed in job_runs for date < max."""
    conn, user_id = nav_env
    _seed_stock(conn, SYM_EQ)
    _seed_bar(conn, SYM_EQ, DAY_1, 48_000)
    _seed_bar(conn, SYM_EQ, DAY_2, 50_000)

    account_id = _create_account(conn, user_id, initial_cash=100_000_000)
    _set_base_cash(conn, account_id, available=0)
    _set_base_position(conn, account_id, SYM_EQ, available=2_000, avg_cost=50_000)

    compute_portfolio_nav(conn, DAY_2)
    conn.commit()

    class _StubGemtrade:
        def now(self) -> datetime.datetime:
            return datetime.datetime(2030, 5, 6, 16, 0, tzinfo=VIETNAM_TZ)

        @contextmanager
        def connect(self) -> Iterator[psycopg.Connection]:
            yield conn

    try:
        with pytest.raises(Failure) as exc_info:
            portfolio_nav_asset(build_asset_context(), _StubGemtrade())  # type: ignore[arg-type]
        assert exc_info.value.description is not None
        assert "không giữ lịch sử vị thế" in exc_info.value.description
        assert [row[0] for row in _fetch_nav_rows(conn, account_id)] == [DAY_2]

        job_row = conn.execute(
            "SELECT status, error FROM job_runs"
            " WHERE job = 'portfolio_nav' AND partition = %s"
            " ORDER BY id DESC LIMIT 1",
            (DAY_1.isoformat(),),
        ).fetchone()
        assert job_row is not None
        assert job_row[0] == "failed"
        assert "không giữ lịch sử vị thế" in str(job_row[1])
    finally:
        conn.rollback()
        conn.execute(
            "DELETE FROM job_runs WHERE job = 'portfolio_nav' AND partition = %s",
            (DAY_1.isoformat(),),
        )
        conn.commit()

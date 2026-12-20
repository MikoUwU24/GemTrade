"""Postgres integration tests for nightly season_standings (F-18, BR-93, P7.4)."""

from __future__ import annotations

import datetime
import uuid
from collections.abc import Iterator
from decimal import Decimal

import psycopg
import pytest

from gemtrade_data.db.repo import upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.jobs.portfolio_nav import compute_portfolio_nav
from gemtrade_data.jobs.season_standings import compute_season_standings
from gemtrade_data.marketdata.clock import VIETNAM_TZ

SEASON_START = datetime.date(2030, 8, 5)
DAY_1 = datetime.date(2030, 8, 5)
DAY_2 = datetime.date(2030, 8, 6)
DAY_3 = datetime.date(2030, 8, 7)
SEASON_END = datetime.date(2030, 8, 8)
AFTER_END_1 = datetime.date(2030, 8, 9)
AFTER_END_2 = datetime.date(2030, 8, 10)
ALL_DATES = (DAY_1, DAY_2, DAY_3, SEASON_END, AFTER_END_1, AFTER_END_2)
CREATED_AT = datetime.datetime(2030, 8, 1, 9, 0, tzinfo=VIETNAM_TZ)

SEA_SYMS = ("SEA01", "SEA02", "SEA03", "SEA04")
SEASON_PREFIX = "C3PyTestSeason-"


@pytest.fixture
def standings_env(db_conn: psycopg.Connection) -> Iterator[psycopg.Connection]:
    """Isolate synthetic 2030 season data and clean up all rows in finally."""
    _cleanup(db_conn)
    upsert_instruments(
        db_conn,
        [InstrumentInfo(sym, "HOSE", f"{sym} Corp", "stock", 0) for sym in SEA_SYMS],
    )
    db_conn.commit()
    try:
        yield db_conn
    finally:
        db_conn.rollback()
        _cleanup(db_conn)


def _cleanup(conn: psycopg.Connection) -> None:
    conn.execute("DELETE FROM portfolio_nav_daily WHERE date = ANY(%s)", (list(ALL_DATES),))
    conn.execute("DELETE FROM seasons WHERE name LIKE %s", (f"{SEASON_PREFIX}%",))
    conn.execute("DELETE FROM users WHERE email LIKE %s", ("c3-standings-%@example.com",))
    conn.execute("DELETE FROM ohlcv_1d WHERE symbol = ANY(%s)", (list(SEA_SYMS),))
    conn.execute("DELETE FROM instruments WHERE symbol = ANY(%s)", (list(SEA_SYMS),))
    conn.commit()


def _create_user(conn: psycopg.Connection, label: str) -> str:
    user_id = str(uuid.uuid4())
    conn.execute(
        """
        INSERT INTO users (id, email, password_hash, nickname, terms_accepted_at, email_verified_at)
        VALUES (%s, %s, 'hash', %s, %s, %s)
        """,
        (
            user_id,
            f"c3-standings-{label}-{user_id[:8]}@example.com",
            f"nick-{label}",
            CREATED_AT,
            CREATED_AT,
        ),
    )
    conn.commit()
    return user_id


def _create_season(
    conn: psycopg.Connection,
    name: str,
    *,
    starts_on: datetime.date = SEASON_START,
    ends_on: datetime.date = SEASON_END,
    cancelled_at: datetime.datetime | None = None,
) -> str:
    season_id = str(uuid.uuid4())
    conn.execute(
        """
        INSERT INTO seasons
            (id, name, market, starts_on, ends_on, account_kind, initial_cash, rules, cancelled_at)
        VALUES (%s, %s, 'vn', %s, %s, 'base', 100000000, '{}'::jsonb, %s)
        """,
        (season_id, f"{SEASON_PREFIX}{name}", starts_on, ends_on, cancelled_at),
    )
    conn.commit()
    return season_id


def _create_entry(
    conn: psycopg.Connection,
    season_id: str,
    user_id: str,
    *,
    status: str = "active",
    initial_cash: int = 100_000_000,
) -> str:
    account_id = str(uuid.uuid4())
    acc_status = "frozen" if status == "disqualified" else "active"
    conn.execute(
        """
        INSERT INTO paper_accounts
            (id, user_id, kind, purpose, season_id, period_no, initial_cash, status)
        VALUES (%s, %s, 'base', 'competition', %s, 1, %s, %s)
        """,
        (account_id, user_id, season_id, initial_cash, acc_status),
    )
    conn.execute(
        "INSERT INTO cash_balances (account_id, available, held) VALUES (%s, %s, 0)",
        (account_id, initial_cash),
    )
    conn.execute(
        """
        INSERT INTO season_entries (season_id, user_id, account_id, status, disqualified_reason)
        VALUES (%s, %s, %s, %s, %s)
        """,
        (
            season_id,
            user_id,
            account_id,
            status,
            "rule violation" if status == "disqualified" else None,
        ),
    )
    conn.commit()
    return account_id


def _seed_nav_series(
    conn: psycopg.Connection,
    account_id: str,
    points: list[tuple[datetime.date, int, int, Decimal]],
) -> None:
    """Insert (date, nav, net_flow, twr_index) rows into portfolio_nav_daily."""
    for day, nav, net_flow, twr_index in points:
        conn.execute(
            """
            INSERT INTO portfolio_nav_daily
                (account_id, date, currency, cash, market_value, nav, net_flow, twr_index)
            VALUES (%s, %s, 'VND', %s, 0, %s, %s, %s)
            ON CONFLICT (account_id, date) DO UPDATE SET
                nav = EXCLUDED.nav,
                net_flow = EXCLUDED.net_flow,
                twr_index = EXCLUDED.twr_index
            """,
            (account_id, day, nav, nav, net_flow, twr_index),
        )
    conn.commit()


def _seed_fills(
    conn: psycopg.Connection,
    account_id: str,
    symbols: list[str],
    *,
    trading_date: datetime.date = DAY_1,
) -> None:
    """Create one filled order + one fill row per entry in `symbols`."""
    bar_ts = datetime.datetime.combine(trading_date, datetime.time(10, 0), tzinfo=VIETNAM_TZ)
    for idx, sym in enumerate(symbols):
        order_id = str(uuid.uuid4())
        conn.execute(
            """
            INSERT INTO orders (
                id, account_id, client_order_id, request_fingerprint, market, symbol, side,
                type, qty, limit_price, hold_price, filled_qty, status, trading_date, placed_at,
                eligible_from
            )
            VALUES (
                %s, %s, %s, %s, 'HOSE', %s, 'buy', 'LO', 100, 10000, 10000, 100, 'filled',
                %s, %s, %s
            )
            """,
            (
                order_id,
                account_id,
                f"c3-{account_id[:8]}-{idx}-{uuid.uuid4().hex[:6]}",
                f"fp-{uuid.uuid4().hex}",
                sym,
                trading_date,
                bar_ts,
                bar_ts,
            ),
        )
        conn.execute(
            """
            INSERT INTO fills (order_id, price, qty, fee, tax, bar_ts)
            VALUES (%s, 10000, 100, 1500, 0, %s)
            """,
            (order_id, bar_ts),
        )
    conn.commit()


def _fetch_standings(
    conn: psycopg.Connection, season_id: str, date: datetime.date
) -> dict[str, tuple[int | None, Decimal, Decimal, int, int, bool]]:
    rows = conn.execute(
        """
        SELECT user_id::text, rank, twr, max_drawdown, fill_count, symbol_count, eligible
        FROM public.season_standings
        WHERE season_id = %s AND date = %s
        """,
        (season_id, date),
    ).fetchall()
    return {
        str(r[0]): (
            None if r[1] is None else int(r[1]),
            Decimal(r[2]),
            Decimal(r[3]),
            int(r[4]),
            int(r[5]),
            bool(r[6]),
        )
        for r in rows
    }


@pytest.mark.db
def test_tie_break_prefers_smaller_max_drawdown(standings_env: psycopg.Connection) -> None:
    """Two eligible players with identical TWR: smaller max_drawdown MUST rank #1."""
    conn = standings_env
    season_id = _create_season(conn, "tiebreak")
    user_low_dd = _create_user(conn, "lowdd")
    user_high_dd = _create_user(conn, "highdd")

    acc_low = _create_entry(conn, season_id, user_low_dd)
    acc_high = _create_entry(conn, season_id, user_high_dd)

    # Both end at twr_index = 1.10 (TWR = +10%).
    # Low-DD path: 100M -> 105M -> 110M (max_drawdown = 0.0).
    _seed_nav_series(
        conn,
        acc_low,
        [
            (DAY_1, 100_000_000, 100_000_000, Decimal("1.0")),
            (DAY_2, 105_000_000, 0, Decimal("1.05")),
            (DAY_3, 110_000_000, 0, Decimal("1.10")),
        ],
    )
    # High-DD path: 100M -> 80M -> 110M (max_drawdown = 0.20).
    _seed_nav_series(
        conn,
        acc_high,
        [
            (DAY_1, 100_000_000, 100_000_000, Decimal("1.0")),
            (DAY_2, 80_000_000, 0, Decimal("0.80")),
            (DAY_3, 110_000_000, 0, Decimal("1.10")),
        ],
    )

    eligible_syms = ["SEA01", "SEA02", "SEA03", "SEA01", "SEA02"]
    _seed_fills(conn, acc_low, eligible_syms, trading_date=DAY_1)
    _seed_fills(conn, acc_high, eligible_syms, trading_date=DAY_1)

    outcome = compute_season_standings(conn, DAY_3)
    assert outcome.status == "success"
    assert outcome.detail["seasons"] >= 1
    assert outcome.detail["entries"] >= 2
    assert outcome.detail["ranked"] >= 2

    standings = _fetch_standings(conn, season_id, DAY_3)
    rank_low, twr_low, dd_low, fills_low, syms_low, elig_low = standings[user_low_dd]
    rank_high, twr_high, dd_high, fills_high, syms_high, elig_high = standings[user_high_dd]

    assert elig_low is True
    assert elig_high is True
    assert twr_low == Decimal("0.10")
    assert twr_high == Decimal("0.10")
    assert dd_low == Decimal("0")
    assert abs(dd_high - Decimal("0.2")) < Decimal("0.0001")
    assert (fills_low, syms_low) == (5, 3)
    assert (fills_high, syms_high) == (5, 3)
    assert rank_low == 1
    assert rank_high == 2


@pytest.mark.db
def test_ineligible_by_fill_count_or_symbol_count(standings_env: psycopg.Connection) -> None:
    """BR-93: <5 fills OR <3 distinct symbols -> eligible=False and rank=None."""
    conn = standings_env
    season_id = _create_season(conn, "ineligible")
    user_few_fills = _create_user(conn, "fewfills")
    user_few_syms = _create_user(conn, "fewsyms")
    user_ok = _create_user(conn, "ok")

    acc_few_fills = _create_entry(conn, season_id, user_few_fills)
    acc_few_syms = _create_entry(conn, season_id, user_few_syms)
    acc_ok = _create_entry(conn, season_id, user_ok)

    # Ineligible players have higher TWR (+30%, +25%) than eligible player (+5%).
    _seed_nav_series(
        conn,
        acc_few_fills,
        [
            (DAY_1, 100_000_000, 100_000_000, Decimal("1.0")),
            (DAY_2, 130_000_000, 0, Decimal("1.30")),
        ],
    )
    _seed_nav_series(
        conn,
        acc_few_syms,
        [
            (DAY_1, 100_000_000, 100_000_000, Decimal("1.0")),
            (DAY_2, 125_000_000, 0, Decimal("1.25")),
        ],
    )
    _seed_nav_series(
        conn,
        acc_ok,
        [
            (DAY_1, 100_000_000, 100_000_000, Decimal("1.0")),
            (DAY_2, 105_000_000, 0, Decimal("1.05")),
        ],
    )

    # 4 fills across 3 symbols -> fails min 5 fills.
    _seed_fills(conn, acc_few_fills, ["SEA01", "SEA02", "SEA03", "SEA01"], trading_date=DAY_1)
    # 5 fills across 2 symbols -> fails min 3 distinct symbols.
    _seed_fills(
        conn, acc_few_syms, ["SEA01", "SEA02", "SEA01", "SEA02", "SEA01"], trading_date=DAY_1
    )
    # 5 fills across 3 symbols -> eligible.
    _seed_fills(conn, acc_ok, ["SEA01", "SEA02", "SEA03", "SEA01", "SEA02"], trading_date=DAY_1)

    compute_season_standings(conn, DAY_2)
    standings = _fetch_standings(conn, season_id, DAY_2)

    assert standings[user_few_fills][0] is None
    assert standings[user_few_fills][5] is False
    assert standings[user_few_fills][3:5] == (4, 3)

    assert standings[user_few_syms][0] is None
    assert standings[user_few_syms][5] is False
    assert standings[user_few_syms][3:5] == (5, 2)

    assert standings[user_ok][0] == 1
    assert standings[user_ok][5] is True


@pytest.mark.db
def test_disqualified_entry_is_ineligible_and_unranked(standings_env: psycopg.Connection) -> None:
    """Disqualified player does not get eligible=True or occupy a rank."""
    conn = standings_env
    season_id = _create_season(conn, "disq")
    user_disq = _create_user(conn, "disq")
    user_active = _create_user(conn, "active")

    acc_disq = _create_entry(conn, season_id, user_disq, status="disqualified")
    acc_active = _create_entry(conn, season_id, user_active, status="active")

    _seed_nav_series(
        conn,
        acc_disq,
        [
            (DAY_1, 100_000_000, 100_000_000, Decimal("1.0")),
            (DAY_2, 150_000_000, 0, Decimal("1.50")),
        ],
    )
    _seed_nav_series(
        conn,
        acc_active,
        [
            (DAY_1, 100_000_000, 100_000_000, Decimal("1.0")),
            (DAY_2, 102_000_000, 0, Decimal("1.02")),
        ],
    )
    syms = ["SEA01", "SEA02", "SEA03", "SEA01", "SEA02"]
    _seed_fills(conn, acc_disq, syms, trading_date=DAY_1)
    _seed_fills(conn, acc_active, syms, trading_date=DAY_1)

    compute_season_standings(conn, DAY_2)
    standings = _fetch_standings(conn, season_id, DAY_2)

    assert standings[user_disq][0] is None
    assert standings[user_disq][5] is False
    assert standings[user_active][0] == 1
    assert standings[user_active][5] is True


@pytest.mark.db
def test_rerun_same_date_is_idempotent_and_locks_finished_season(
    standings_env: psycopg.Connection,
) -> None:
    """Rerunning same trading_date upserts cleanly; finished season locks once after ends_on."""
    conn = standings_env
    season_id = _create_season(conn, "idempotent")
    user_id = _create_user(conn, "idem")
    acc_id = _create_entry(conn, season_id, user_id)

    _seed_nav_series(
        conn,
        acc_id,
        [
            (DAY_1, 100_000_000, 100_000_000, Decimal("1.0")),
            (DAY_2, 112_000_000, 0, Decimal("1.12")),
        ],
    )
    _seed_fills(conn, acc_id, ["SEA01", "SEA02", "SEA03", "SEA04", "SEA01"], trading_date=DAY_1)

    compute_season_standings(conn, DAY_2)
    compute_season_standings(conn, DAY_2)

    count_row = conn.execute(
        "SELECT count(*) FROM public.season_standings WHERE season_id = %s AND date = %s",
        (season_id, DAY_2),
    ).fetchone()
    assert count_row == (1,)

    # First run after SEASON_END locks final standings on AFTER_END_1.
    compute_season_standings(conn, AFTER_END_1)
    assert user_id in _fetch_standings(conn, season_id, AFTER_END_1)

    # Rerunning AFTER_END_1 is idempotent.
    compute_season_standings(conn, AFTER_END_1)
    count_final = conn.execute(
        "SELECT count(*) FROM public.season_standings WHERE season_id = %s AND date = %s",
        (season_id, AFTER_END_1),
    ).fetchone()
    assert count_final == (1,)

    # Subsequent day AFTER_END_2 does NOT create another snapshot for the already-finalized season.
    compute_season_standings(conn, AFTER_END_2)
    assert _fetch_standings(conn, season_id, AFTER_END_2) == {}


@pytest.mark.db
def test_portfolio_nav_writes_row_for_competition_account(
    standings_env: psycopg.Connection,
) -> None:
    """Context confirmation: compute_portfolio_nav covers purpose='competition' accounts."""
    conn = standings_env
    season_id = _create_season(conn, "compnav")
    user_id = _create_user(conn, "compnav")
    acc_id = _create_entry(conn, season_id, user_id, initial_cash=100_000_000)

    upsert_daily_bars(
        conn,
        [DailyBar("SEA01", DAY_1, 50_000, 50_000, 50_000, 50_000, 100, "test")],
    )
    conn.execute(
        "UPDATE cash_balances SET available = 50000000 WHERE account_id = %s",
        (acc_id,),
    )
    conn.execute(
        """
        INSERT INTO positions (account_id, symbol, qty_available, qty_held, qty_pending, avg_cost)
        VALUES (%s, 'SEA01', 1000, 0, 0, 50000)
        """,
        (acc_id,),
    )
    conn.commit()

    outcome = compute_portfolio_nav(conn, DAY_1)
    assert outcome.status == "success"

    row = conn.execute(
        "SELECT nav, twr_index FROM public.portfolio_nav_daily WHERE account_id = %s AND date = %s",
        (acc_id, DAY_1),
    ).fetchone()
    assert row is not None
    assert Decimal(row[0]) == Decimal("100000000")
    assert Decimal(row[1]) == Decimal("1")


def test_cli_season_standings_parses_date() -> None:
    from gemtrade_data.cli import _parse_args

    args = _parse_args(["season-standings", "--date", "2030-08-06"])
    assert args.command == "season-standings"
    assert args.date == DAY_2

    args_default = _parse_args(["season-standings"])
    assert args_default.command == "season-standings"
    assert args_default.date is None


@pytest.mark.db
def test_drawdown_includes_day1_loss_and_bankrupt_nav_and_logs_missing_nav(
    standings_env: psycopg.Connection,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """C4/C5: day-1 drop counts in drawdown, nav<=0 gives 1, missing NAV logs warning."""
    conn = standings_env
    season_id = _create_season(conn, "c4-c5")
    u_day1_loss = _create_user(conn, "c4-day1")
    u_bankrupt = _create_user(conn, "c4-bankrupt")
    u_no_nav = _create_user(conn, "c5-nonav")

    acc_day1 = _create_entry(conn, season_id, u_day1_loss)
    acc_bankrupt = _create_entry(conn, season_id, u_bankrupt)
    acc_no_nav = _create_entry(conn, season_id, u_no_nav)

    # Day 1 drops 20% from initial_cash (twr_index 1.0 -> 0.80), Day 2 rebounds to 0.90.
    _seed_nav_series(
        conn,
        acc_day1,
        [
            (DAY_1, 80_000_000, 100_000_000, Decimal("0.80")),
            (DAY_2, 90_000_000, 0, Decimal("0.90")),
        ],
    )
    # Account drops below zero on Day 1.
    _seed_nav_series(
        conn,
        acc_bankrupt,
        [
            (DAY_1, -5_000_000, 100_000_000, Decimal("-0.05")),
            (DAY_2, -5_000_000, 0, Decimal("-0.05")),
        ],
    )
    for acc_id in (acc_day1, acc_bankrupt, acc_no_nav):
        _seed_fills(conn, acc_id, ["SEA01", "SEA02", "SEA03", "SEA01", "SEA02"], trading_date=DAY_1)

    with caplog.at_level("WARNING", logger="gemtrade_data.jobs.season_standings"):
        compute_season_standings(conn, DAY_2)

    rows = _fetch_standings(conn, season_id, DAY_2)
    assert rows[u_day1_loss][2] == Decimal("0.2")
    assert rows[u_bankrupt][2] == Decimal("1")
    assert rows[u_no_nav][1] == Decimal("0")
    assert any(acc_no_nav in rec.message for rec in caplog.records)


@pytest.mark.db
def test_first_nav_row_of_a_late_registration_counts_towards_twr(
    standings_env: psycopg.Connection,
) -> None:
    """BR-93: registering after the last batch before the start must not lose day 1's result."""
    conn = standings_env
    season_id = _create_season(conn, "late-registration")
    user_id = _create_user(conn, "late")
    account_id = _create_entry(conn, season_id, user_id)
    conn.execute(
        "UPDATE cash_balances SET available = 110000000 WHERE account_id = %s", (account_id,)
    )
    conn.commit()

    compute_portfolio_nav(conn, DAY_1)
    compute_season_standings(conn, DAY_1)

    assert _fetch_standings(conn, season_id, DAY_1)[user_id][1] == Decimal("0.1")

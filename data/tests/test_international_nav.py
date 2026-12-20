"""International account NAV in USD cents and TWR (F-31, BR-192, BR-198)."""

from __future__ import annotations

import datetime
import uuid
from collections.abc import Iterator
from decimal import Decimal

import psycopg
import pytest
from conftest import US_TEST_SYMBOL, seed_us_symbol

from gemtrade_data.db.repo import upsert_daily_bars
from gemtrade_data.domain import DailyBar
from gemtrade_data.jobs.international_nav import (
    compute_international_nav,
    wallet_value_usd_cents,
)
from gemtrade_data.jobs.portfolio_nav import PortfolioNavDateError

DAY_1 = datetime.date(2030, 5, 6)
DAY_2 = datetime.date(2030, 5, 7)
FX_TS = datetime.datetime(2030, 5, 5, 23, 0, tzinfo=datetime.UTC)
CREATED_AT = datetime.datetime(2030, 5, 1, 0, 0, tzinfo=datetime.UTC)
INITIAL_CASH = 1_000_000


@pytest.fixture
def intl_env(db_conn: psycopg.Connection) -> Iterator[tuple[psycopg.Connection, str]]:
    user_id = str(uuid.uuid4())
    db_conn.execute(
        "INSERT INTO users"
        " (id, email, password_hash, nickname, terms_accepted_at, email_verified_at)"
        " VALUES (%s, %s, 'hash', %s, %s, %s)",
        (user_id, f"intl-{user_id}@example.com", f"in-{user_id[:8]}", CREATED_AT, CREATED_AT),
    )
    db_conn.commit()
    try:
        yield db_conn, user_id
    finally:
        db_conn.rollback()
        db_conn.execute("DELETE FROM users WHERE id = %s", (user_id,))
        db_conn.commit()


def _account(conn: psycopg.Connection, user_id: str, kind: str = "international") -> str:
    account_id = str(uuid.uuid4())
    conn.execute(
        """
        INSERT INTO paper_accounts
          (id, user_id, kind, purpose, period_no, initial_cash, status, created_at)
        VALUES (%s, %s, %s, 'personal', 1, %s, 'active', %s)
        """,
        (account_id, user_id, kind, INITIAL_CASH, CREATED_AT),
    )
    return account_id


def _wallet(conn: psycopg.Connection, account_id: str, currency: str, available: int) -> None:
    conn.execute(
        """
        INSERT INTO wallet_balances (account_id, currency, available, held)
        VALUES (%s, %s, %s, 0)
        ON CONFLICT (account_id, currency) DO UPDATE SET available = EXCLUDED.available
        """,
        (account_id, currency, available),
    )


def _fx(conn: psycopg.Connection, pair: str, rate: str, ts: datetime.datetime = FX_TS) -> None:
    conn.execute(
        "INSERT INTO fx_rates (pair, ts, rate, source) VALUES (%s, %s, %s, 'test')",
        (pair, ts, rate),
    )


def _nav_rows(conn: psycopg.Connection, account_id: str) -> list[tuple[object, ...]]:
    return conn.execute(
        "SELECT date, currency, cash, market_value, nav, net_flow, twr_index"
        " FROM portfolio_nav_daily WHERE account_id = %s ORDER BY date",
        (account_id,),
    ).fetchall()


def test_wallet_conversion_rounds_half_up_to_cents() -> None:
    rates = {"EURUSD": Decimal("1.1"), "USDJPY": Decimal("150")}
    assert wallet_value_usd_cents("EUR", 5, rates) == 6  # 5.5 cents, half-up (floor would be 5)
    assert wallet_value_usd_cents("EUR", 4, rates) == 4  # 4.4
    assert wallet_value_usd_cents("JPY", 150, rates) == 100  # 1 USD
    assert wallet_value_usd_cents("USD", 123, rates) == 123
    assert wallet_value_usd_cents("GBP", 100, rates) is None


def test_nav_row_converts_wallets_and_positions_at_utc_midnight_date(
    intl_env: tuple[psycopg.Connection, str],
) -> None:
    conn, user_id = intl_env
    seed_us_symbol(conn, trading_date=DAY_1)
    upsert_daily_bars(
        conn,
        [
            DailyBar(
                US_TEST_SYMBOL,
                DAY_1 - datetime.timedelta(days=1),
                18000,
                18500,
                17900,
                18000,
                500,
                "test",
            )
        ],
    )
    account = _account(conn, user_id)
    _wallet(conn, account, "USD", 100_000)
    _wallet(conn, account, "EUR", 50_000)  # 500.00 EUR * 1.0850 = 542.50 USD
    _wallet(conn, account, "JPY", 100_000)  # 100000 / 150.25 = 665.5574 USD -> 66556 cents
    _fx(conn, "EURUSD", "1.08500000")
    _fx(conn, "USDJPY", "150.25000000")
    conn.execute(
        "INSERT INTO positions (account_id, symbol, qty_available, qty_held, qty_pending, avg_cost)"
        " VALUES (%s, %s, 8, 1, 1, 17000)",
        (account, US_TEST_SYMBOL),
    )
    conn.commit()

    outcome = compute_international_nav(conn, DAY_1)

    assert outcome.status == "success"
    assert outcome.rows == 1
    cash = 100_000 + 54_250 + 66_556
    market_value = 10 * 18_000
    assert _nav_rows(conn, account) == [
        (
            DAY_1,
            "USD",
            Decimal(cash),
            Decimal(market_value),
            Decimal(cash + market_value),
            Decimal(INITIAL_CASH),
            Decimal(1),
        )
    ]


def test_rerun_is_idempotent_and_uses_latest_fx(
    intl_env: tuple[psycopg.Connection, str],
) -> None:
    conn, user_id = intl_env
    account = _account(conn, user_id)
    _wallet(conn, account, "EUR", 10_000)
    _fx(conn, "EURUSD", "1.00000000", FX_TS - datetime.timedelta(days=1))
    _fx(conn, "EURUSD", "1.20000000")
    conn.commit()

    compute_international_nav(conn, DAY_1)
    compute_international_nav(conn, DAY_1)

    rows = _nav_rows(conn, account)
    assert len(rows) == 1
    assert rows[0][2] == Decimal(12_000)


def test_fx_exchange_inside_account_is_not_a_flow_and_twr_follows_nav(
    intl_env: tuple[psycopg.Connection, str],
) -> None:
    conn, user_id = intl_env
    account = _account(conn, user_id)
    _wallet(conn, account, "USD", INITIAL_CASH)
    _fx(conn, "EURUSD", "1.25000000")
    conn.commit()
    compute_international_nav(conn, DAY_1)

    # Exchange 400000 USD cents into 320000 EUR cents (at 1.25): wallets move, NAV is unchanged.
    _wallet(conn, account, "USD", 600_000)
    _wallet(conn, account, "EUR", 320_000)
    conn.commit()
    compute_international_nav(conn, DAY_2)

    first, second = _nav_rows(conn, account)
    assert first[5] == Decimal(INITIAL_CASH)
    assert second[4] == Decimal(INITIAL_CASH)
    assert second[5] == Decimal(0)
    assert second[6] == Decimal(1)

    _wallet(conn, account, "USD", 600_000 + 100_000)
    conn.commit()
    compute_international_nav(conn, DAY_2)
    assert _nav_rows(conn, account)[1][6] == Decimal("1.1")


def test_missing_fx_or_price_skips_account_with_partial_status(
    intl_env: tuple[psycopg.Connection, str],
) -> None:
    conn, user_id = intl_env
    seed_us_symbol(conn, trading_date=DAY_1)
    no_fx = _account(conn, user_id)
    _wallet(conn, no_fx, "GBP", 1_000)
    other_user = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO users"
        " (id, email, password_hash, nickname, terms_accepted_at, email_verified_at)"
        " VALUES (%s, %s, 'hash', %s, %s, %s)",
        (
            other_user,
            f"intl-{other_user}@example.com",
            f"in-{other_user[:8]}",
            CREATED_AT,
            CREATED_AT,
        ),
    )
    no_px = _account(conn, other_user)
    _wallet(conn, no_px, "USD", 1_000)
    conn.execute(
        "INSERT INTO positions (account_id, symbol, qty_available, qty_held, qty_pending, avg_cost)"
        " VALUES (%s, %s, 1, 0, 0, 100)",
        (no_px, US_TEST_SYMBOL),
    )
    conn.commit()

    outcome = compute_international_nav(conn, DAY_1)

    assert outcome.status == "partial"
    assert outcome.rows == 0
    assert _nav_rows(conn, no_fx) == []
    assert _nav_rows(conn, no_px) == []
    conn.rollback()
    conn.execute("DELETE FROM users WHERE id = %s", (other_user,))
    conn.commit()


def test_vn_accounts_are_not_touched_and_date_guard_applies(
    intl_env: tuple[psycopg.Connection, str],
) -> None:
    conn, user_id = intl_env
    vn = _account(conn, user_id, kind="base")
    conn.execute("INSERT INTO cash_balances (account_id, available, held) VALUES (%s, 5, 0)", (vn,))
    intl = _account(conn, user_id)
    _wallet(conn, intl, "USD", 100)
    conn.commit()

    compute_international_nav(conn, DAY_2)

    assert _nav_rows(conn, vn) == []
    with pytest.raises(PortfolioNavDateError):
        compute_international_nav(conn, DAY_1)


def test_snapshot_ignores_fx_ticks_and_bars_after_midnight_utc(
    intl_env: tuple[psycopg.Connection, str],
) -> None:
    conn, user_id = intl_env
    seed_us_symbol(conn, trading_date=DAY_1)
    prior = DAY_1 - datetime.timedelta(days=1)
    upsert_daily_bars(
        conn,
        [
            DailyBar(US_TEST_SYMBOL, prior, 18000, 18000, 18000, 18000, 1, "test"),
            DailyBar(US_TEST_SYMBOL, DAY_1, 99000, 99000, 99000, 99000, 1, "test"),
        ],
    )
    account = _account(conn, user_id)
    _wallet(conn, account, "EUR", 10_000)
    conn.execute(
        "INSERT INTO positions (account_id, symbol, qty_available, qty_held, qty_pending, avg_cost)"
        " VALUES (%s, %s, 1, 0, 0, 100)",
        (account, US_TEST_SYMBOL),
    )
    midnight = datetime.datetime.combine(DAY_1, datetime.time.min, tzinfo=datetime.UTC)
    _fx(conn, "EURUSD", "1.20000000", midnight)  # exactly at 00:00 counts
    _fx(conn, "EURUSD", "9.00000000", midnight + datetime.timedelta(minutes=30))
    conn.commit()

    compute_international_nav(conn, DAY_1)
    first = _nav_rows(conn, account)
    compute_international_nav(conn, DAY_1)

    assert _nav_rows(conn, account) == first
    assert first[0][2] == Decimal(12_000)
    assert first[0][3] == Decimal(18_000)


EU_JP_SYMBOLS = ("VOD.L", "7203.T", "CPG.L")


def _seed_eu_jp_position_bars(conn: psycopg.Connection) -> None:
    for symbol, exchange, scale, market, currency in (
        ("VOD.L", "LSE", 2, "lse", "GBP"),
        ("7203.T", "TSE", 1, "tse", "JPY"),
        ("CPG.L", "LSE", 2, "lse", "USD"),
    ):
        conn.execute(
            "INSERT INTO instruments"
            " (symbol, exchange, name, kind, price_scale, status, market, currency)"
            " VALUES (%s, %s, %s, 'stock', %s, 'listed', %s, %s) ON CONFLICT (symbol) DO NOTHING",
            (symbol, exchange, symbol, scale, market, currency),
        )
    previous_day = DAY_1 - datetime.timedelta(days=1)
    upsert_daily_bars(
        conn,
        [
            DailyBar("VOD.L", previous_day, 123_450, 123_450, 123_450, 123_450, 1, "test"),
            DailyBar("CPG.L", previous_day, 3_633, 3_633, 3_633, 3_633, 1, "test"),
            DailyBar("7203.T", previous_day, 28_340, 28_340, 28_340, 28_340, 1, "test"),
        ],
    )


def _drop_eu_jp_symbols(conn: psycopg.Connection) -> None:
    conn.rollback()
    conn.execute("DELETE FROM ohlcv_1d WHERE symbol = ANY(%s)", (list(EU_JP_SYMBOLS),))
    conn.execute("DELETE FROM positions WHERE symbol = ANY(%s)", (list(EU_JP_SYMBOLS),))
    conn.execute("DELETE FROM instruments WHERE symbol = ANY(%s)", (list(EU_JP_SYMBOLS),))
    conn.commit()


def test_lse_and_tse_positions_are_valued_in_usd_through_their_wallet_currency(
    intl_env: tuple[psycopg.Connection, str],
) -> None:
    """BR-192: 10 VOD.L at 1 234,50 p and 100 7203.T at 2 834 yen, floored to USD cents."""
    conn, user_id = intl_env
    try:
        _seed_eu_jp_position_bars(conn)
        account = _account(conn, user_id)
        _fx(conn, "GBPUSD", "1.25000000")
        _fx(conn, "USDJPY", "150.00000000")
        for symbol, qty in (("VOD.L", 10), ("7203.T", 100)):
            conn.execute(
                "INSERT INTO positions"
                " (account_id, symbol, qty_available, qty_held, qty_pending, avg_cost)"
                " VALUES (%s, %s, %s, 0, 0, 1)",
                (account, symbol, qty),
            )
        conn.commit()

        outcome = compute_international_nav(conn, DAY_1)

        assert outcome.status == "success"
        # 12 345 p x 1.25 = 15 431.25 cents -> 15 431; 283 400 yen / 150 = 188 933.33 -> 188 933.
        assert _nav_rows(conn, account)[0][3] == Decimal(15_431 + 188_933)
    finally:
        _drop_eu_jp_symbols(conn)


def test_dollar_quoted_lse_position_needs_no_fx_rate(
    intl_env: tuple[psycopg.Connection, str],
) -> None:
    """BR-172: 10 CPG.L at 36.33 USD are 36 330 cents, never divided like pence."""
    conn, user_id = intl_env
    try:
        _seed_eu_jp_position_bars(conn)
        account = _account(conn, user_id)
        conn.execute(
            "INSERT INTO positions"
            " (account_id, symbol, qty_available, qty_held, qty_pending, avg_cost)"
            " VALUES (%s, 'CPG.L', 10, 0, 0, 1)",
            (account,),
        )
        conn.commit()

        outcome = compute_international_nav(conn, DAY_1)

        assert outcome.status == "success"
        assert _nav_rows(conn, account)[0][3] == Decimal(36_330)
    finally:
        _drop_eu_jp_symbols(conn)


def test_eu_jp_position_without_its_fx_rate_skips_the_account(
    intl_env: tuple[psycopg.Connection, str],
) -> None:
    conn, user_id = intl_env
    try:
        _seed_eu_jp_position_bars(conn)
        account = _account(conn, user_id)
        conn.execute(
            "INSERT INTO positions"
            " (account_id, symbol, qty_available, qty_held, qty_pending, avg_cost)"
            " VALUES (%s, '7203.T', 100, 0, 0, 1)",
            (account,),
        )
        conn.commit()

        outcome = compute_international_nav(conn, DAY_1)

        assert outcome.status == "partial"
        assert "FX:JPY" in outcome.detail["missingPrices"]
        assert _nav_rows(conn, account) == []
    finally:
        _drop_eu_jp_symbols(conn)

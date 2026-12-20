"""Season NAV in the market's currency and per-market standings (F-31, BR-199)."""

from __future__ import annotations

import datetime
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal

import psycopg
import pytest
from test_season_standings import _fetch_standings, _seed_fills

from gemtrade_data.db.job_runs import run_job
from gemtrade_data.jobs.international_nav import compute_international_nav
from gemtrade_data.jobs.portfolio_nav import PortfolioNavDateError
from gemtrade_data.jobs.season_nav import (
    compute_season_nav,
    latest_closed_session,
    run_market_seasons,
)
from gemtrade_data.jobs.season_standings import compute_season_standings

pytestmark = pytest.mark.db

FRIDAY = datetime.date(2030, 6, 7)
MONDAY = datetime.date(2030, 6, 10)
TUESDAY = datetime.date(2030, 6, 11)
SEASON_PREFIX = "SeasonNavTest-"
EMAIL_DOMAIN = "season-nav.example"
SOURCE = "season-nav-test"
SYMBOLS = {
    "SNA.US": ("us", "NYSE", "USD", 2),
    "SNB.US": ("us", "NYSE", "USD", 2),
    "SNC.US": ("us", "NYSE", "USD", 2),
    "SNA.DE": ("xetra", "XETRA", "EUR", 2),
    "SNA.L": ("lse", "LSE", "GBP", 2),
    "SNA.T": ("tse", "TSE", "JPY", 1),
}


def _utc(day: datetime.date, hour: int, minute: int = 0) -> datetime.datetime:
    return datetime.datetime(day.year, day.month, day.day, hour, minute, tzinfo=datetime.UTC)


@dataclass(frozen=True)
class Player:
    user_id: str
    account_id: str


def _cleanup(conn: psycopg.Connection) -> None:
    conn.rollback()
    conn.execute("DELETE FROM users WHERE email LIKE %s", (f"%@{EMAIL_DOMAIN}",))
    conn.execute("DELETE FROM seasons WHERE name LIKE %s", (f"{SEASON_PREFIX}%",))
    conn.execute("DELETE FROM ohlcv_1d WHERE symbol = ANY(%s)", (list(SYMBOLS),))
    conn.execute("DELETE FROM instruments WHERE symbol = ANY(%s)", (list(SYMBOLS),))
    conn.execute("DELETE FROM trading_calendar WHERE source = %s", (SOURCE,))
    conn.execute("DELETE FROM job_runs WHERE job LIKE 'season\\_%\\_us'")
    conn.commit()


@pytest.fixture
def env(db_conn: psycopg.Connection) -> Iterator[psycopg.Connection]:
    _cleanup(db_conn)
    for symbol, (market, exchange, currency, scale) in SYMBOLS.items():
        db_conn.execute(
            "INSERT INTO instruments"
            " (symbol, exchange, name, kind, price_scale, status, market, currency)"
            " VALUES (%s, %s, %s, 'stock', %s, 'listed', %s, %s)",
            (symbol, exchange, symbol, scale, market, currency),
        )
    db_conn.commit()
    try:
        yield db_conn
    finally:
        _cleanup(db_conn)


def _season(conn: psycopg.Connection, market: str, ends_on: datetime.date = TUESDAY) -> str:
    season_id = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO seasons (id, name, market, starts_on, ends_on, account_kind, initial_cash)"
        " VALUES (%s, %s, %s, %s, %s, 'international', 1000000)",
        (season_id, f"{SEASON_PREFIX}{season_id[:8]}", market, FRIDAY, ends_on),
    )
    return season_id


def _player(
    conn: psycopg.Connection, season_id: str, wallet: tuple[str, int], *, held: int = 0
) -> Player:
    user_id, account_id = str(uuid.uuid4()), str(uuid.uuid4())
    now = _utc(FRIDAY, 0)
    currency, available = wallet
    conn.execute(
        "INSERT INTO users"
        " (id, email, password_hash, nickname, terms_accepted_at, email_verified_at)"
        " VALUES (%s, %s, 'hash', %s, %s, %s)",
        (user_id, f"{user_id}@{EMAIL_DOMAIN}", f"sn-{user_id[:8]}", now, now),
    )
    conn.execute(
        "INSERT INTO paper_accounts"
        " (id, user_id, kind, purpose, season_id, period_no, initial_cash, status)"
        " VALUES (%s, %s, 'international', 'competition', %s, 1, 1000000, 'active')",
        (account_id, user_id, season_id),
    )
    conn.execute(
        "INSERT INTO season_entries (season_id, user_id, account_id) VALUES (%s, %s, %s)",
        (season_id, user_id, account_id),
    )
    conn.execute(
        "INSERT INTO wallet_balances (account_id, currency, available, held)"
        " VALUES (%s, %s, %s, %s)",
        (account_id, currency, available, held),
    )
    conn.commit()
    return Player(user_id, account_id)


def _hold(conn: psycopg.Connection, account_id: str, symbol: str, quantity: int) -> None:
    conn.execute(
        "INSERT INTO positions (account_id, symbol, qty_available, qty_held, qty_pending, avg_cost)"
        " VALUES (%s, %s, %s, 0, 0, 100)",
        (account_id, symbol, quantity),
    )
    conn.commit()


def _bar(conn: psycopg.Connection, symbol: str, day: datetime.date, close: int) -> None:
    conn.execute(
        "INSERT INTO ohlcv_1d (symbol, date, open, high, low, close, volume, source)"
        " VALUES (%s, %s, %s, %s, %s, %s, 1, %s)",
        (symbol, day, close, close, close, close, SOURCE),
    )
    conn.commit()


def _session(
    conn: psycopg.Connection, market: str, day: datetime.date, closes_at: datetime.datetime | None
) -> None:
    opens_at = None if closes_at is None else closes_at - datetime.timedelta(hours=6)
    conn.execute(
        "INSERT INTO trading_calendar (market, date, is_trading_day, opens_at, closes_at, source)"
        " VALUES (%s, %s, %s, %s, %s, %s)"
        " ON CONFLICT (market, date) DO UPDATE SET is_trading_day = EXCLUDED.is_trading_day,"
        " opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, source = EXCLUDED.source",
        (market, day, closes_at is not None, opens_at, closes_at, SOURCE),
    )
    conn.commit()


def _nav(conn: psycopg.Connection, account_id: str) -> list[tuple[object, ...]]:
    return conn.execute(
        "SELECT date, currency, cash, market_value, nav, twr_index"
        " FROM portfolio_nav_daily WHERE account_id = %s ORDER BY date",
        (account_id,),
    ).fetchall()


@pytest.mark.parametrize(
    ("market", "currency", "symbol", "close", "market_value"),
    [
        ("us", "USD", "SNA.US", 18_025, 180_250),  # 10 x 180.25 USD, in cents
        ("xetra", "EUR", "SNA.DE", 20_010, 200_100),  # 10 x 200.10 EUR, in cents
        ("lse", "GBP", "SNA.L", 123_455, 12_345),  # 10 x 1 234.55p = 12 345.5p, rounded down
        ("tse", "JPY", "SNA.T", 28_345, 28_345),  # 10 x 2 834.5 yen
    ],
)
def test_nav_is_in_the_season_currency_and_the_first_day_counts(
    env: psycopg.Connection,
    market: str,
    currency: str,
    symbol: str,
    close: int,
    market_value: int,
) -> None:
    player = _player(env, _season(env, market), (currency, 800_000), held=100_000)
    _hold(env, player.account_id, symbol, 10)
    _bar(env, symbol, FRIDAY, close)

    outcome = compute_season_nav(env, market=market, session_date=FRIDAY)

    assert (outcome.status, outcome.rows) == ("success", 1)
    nav = 900_000 + market_value
    assert _nav(env, player.account_id) == [
        (
            FRIDAY,
            currency,
            Decimal(900_000),
            Decimal(market_value),
            Decimal(nav),
            Decimal(nav) / 1_000_000,
        )
    ]


def test_a_later_close_is_not_used_and_a_missing_price_skips_only_that_account(
    env: psycopg.Connection,
) -> None:
    season_id = _season(env, "us")
    priced = _player(env, season_id, ("USD", 0))
    unpriced = _player(env, season_id, ("USD", 500))
    _hold(env, priced.account_id, "SNA.US", 10)
    _hold(env, unpriced.account_id, "SNB.US", 1)
    _bar(env, "SNA.US", FRIDAY, 100)
    _bar(env, "SNA.US", MONDAY, 999)

    outcome = compute_season_nav(env, market="us", session_date=FRIDAY)

    assert outcome.status == "partial"
    assert outcome.detail == {"accounts": 1, "missingPrices": ["SNB.US"]}
    assert _nav(env, priced.account_id)[0][4] == Decimal(1_000)
    assert _nav(env, unpriced.account_id) == []


def test_rerun_is_idempotent_and_an_older_session_is_refused(env: psycopg.Connection) -> None:
    player = _player(env, _season(env, "us"), ("USD", 1_100_000))
    compute_season_nav(env, market="us", session_date=MONDAY)
    compute_season_nav(env, market="us", session_date=MONDAY)
    assert [row[0] for row in _nav(env, player.account_id)] == [MONDAY]
    with pytest.raises(PortfolioNavDateError, match="us season NAV for 2030-06-07"):
        compute_season_nav(env, market="us", session_date=FRIDAY)
    # Tokyo has its own history: New York being ahead does not block it.
    compute_season_nav(env, market="tse", session_date=FRIDAY)


def test_the_usd_nav_job_leaves_season_accounts_alone(env: psycopg.Connection) -> None:
    player = _player(env, _season(env, "us"), ("USD", 1_000_000))
    compute_season_nav(env, market="us", session_date=FRIDAY)
    before = _nav(env, player.account_id)
    env.execute(
        "UPDATE wallet_balances SET available = 2000000 WHERE account_id = %s",
        (player.account_id,),
    )
    env.commit()
    compute_international_nav(env, FRIDAY)
    assert _nav(env, player.account_id) == before


def test_latest_closed_session_skips_open_sessions_and_holidays(env: psycopg.Connection) -> None:
    _session(env, "us", FRIDAY, _utc(FRIDAY, 20))
    _session(env, "us", MONDAY, None)
    _session(env, "us", TUESDAY, _utc(TUESDAY, 20))
    assert latest_closed_session(env, "us", _utc(TUESDAY, 19, 59)) == FRIDAY
    assert latest_closed_session(env, "us", _utc(TUESDAY, 20)) == TUESDAY


def test_market_seasons_rank_players_and_ignore_other_markets(env: psycopg.Connection) -> None:
    _session(env, "us", FRIDAY, _utc(FRIDAY, 20))
    season_id, tokyo_id = _season(env, "us"), _season(env, "tse")
    winner = _player(env, season_id, ("USD", 1_200_000))
    second = _player(env, season_id, ("USD", 1_100_000))
    idle = _player(env, season_id, ("USD", 1_300_000))
    _player(env, tokyo_id, ("JPY", 2_000_000))
    traded = ["SNA.US", "SNB.US", "SNC.US", "SNA.US", "SNB.US"]
    _seed_fills(env, winner.account_id, traded, trading_date=FRIDAY)
    _seed_fills(env, second.account_id, traded, trading_date=FRIDAY)

    outcome = run_market_seasons(env, market="us", now=_utc(FRIDAY, 21), record=run_job)

    assert (outcome.status, outcome.rows) == ("success", 3)
    standings = _fetch_standings(env, season_id, FRIDAY)
    assert standings[winner.user_id][:2] == (1, Decimal("0.2"))
    assert standings[second.user_id][:2] == (2, Decimal("0.1"))
    assert standings[idle.user_id][0] is None
    assert standings[winner.user_id][3:] == (5, 3, True)
    assert _fetch_standings(env, tokyo_id, FRIDAY) == {}


def test_a_season_ending_on_a_holiday_is_finalised_by_the_next_session(
    env: psycopg.Connection,
) -> None:
    season_id = _season(env, "us", ends_on=MONDAY)
    player = _player(env, season_id, ("USD", 1_000_000))
    for day, cash in ((FRIDAY, 1_100_000), (TUESDAY, 5_000_000)):
        env.execute(
            "UPDATE wallet_balances SET available = %s WHERE account_id = %s",
            (cash, player.account_id),
        )
        compute_season_nav(env, market="us", session_date=day)
        compute_season_standings(env, day, market="us")
    final = _fetch_standings(env, season_id, TUESDAY)
    assert final[player.user_id][1] == Decimal("0.1")


def test_run_without_a_calendar_names_the_fix(env: psycopg.Connection) -> None:
    long_ago = datetime.datetime(1990, 1, 1, tzinfo=datetime.UTC)
    with pytest.raises(ValueError, match="build-calendar --market lse"):
        run_market_seasons(env, market="lse", now=long_ago, record=run_job)

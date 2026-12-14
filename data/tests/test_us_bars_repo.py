from __future__ import annotations

import contextlib
import os
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import psycopg
import pytest
from conftest import (
    DEFAULT_TEST_DATABASE_URL,
    SAFE_DATABASE_NAME,
    TRUNCATE_SQL,
    seed_us_symbol,
)

from gemtrade_data.config import Settings
from gemtrade_data.db.connection import connect
from gemtrade_data.international.alpaca_stream import PgRealtimeBarsStore
from gemtrade_data.international.seed import US_REALTIME_GROUP, US_UNIVERSE_GROUP
from gemtrade_data.international.us_bars_repo import DelayedBarRow, UsBarsRepo
from gemtrade_data.international.us_ingest import load_us_baskets
from gemtrade_data.jobs.calendar_markets import MarketCalendarRow, upsert_market_calendar
from gemtrade_data.realtime.bars_repo import Bar1mRow

ET = ZoneInfo("America/New_York")


@pytest.mark.db
def test_upsert_idempotent_updates_latest_prices_and_resumes_after_restart(
    db_conn: psycopg.Connection,
) -> None:
    day = datetime(2030, 1, 2, tzinfo=UTC).date()
    opens_at = datetime(2030, 1, 2, 9, 30, tzinfo=ET).astimezone(UTC)
    closes_at = datetime(2030, 1, 2, 16, 0, tzinfo=ET).astimezone(UTC)
    sym = seed_us_symbol(db_conn, trading_date=day, is_trading_day=True)
    upsert_market_calendar(
        db_conn,
        [MarketCalendarRow("us", day, True, opens_at, closes_at, "test")],
    )

    t1 = datetime(2030, 1, 2, 14, 45, tzinfo=ET).astimezone(UTC)
    t2 = datetime(2030, 1, 2, 15, 0, tzinfo=ET).astimezone(UTC)
    bars = [
        DelayedBarRow(sym, t1, 33865, 34100, 33800, 34050, 12000),
        DelayedBarRow(sym, t2, 34050, 34250, 34010, 34200, 18500),
    ]

    repo1 = UsBarsRepo(db_conn)
    assert repo1.session_for("us", datetime(2030, 1, 2, 15, 44, tzinfo=ET)) is not None
    assert repo1.session_for("us", datetime(2030, 1, 2, 16, 0, tzinfo=ET)) is None

    written = repo1.upsert_bars(bars)
    assert len(written) == 2
    assert repo1.upsert_bars(bars) == []

    latest = db_conn.execute(
        "SELECT close, ts FROM latest_prices WHERE symbol = %s", (sym,)
    ).fetchone()
    assert latest == (34200, t2)

    # New repo instance simulates process restart: reads last stored bar from Postgres.
    repo2 = UsBarsRepo(db_conn)
    assert repo2.last_bar_times([sym, "BRK.B.US"]) == {sym: t2}

    summaries = repo2.session_summaries([sym], opens_at, closes_at)
    assert summaries[sym].open == 33865
    assert summaries[sym].high == 34250
    assert summaries[sym].low == 33800
    assert summaries[sym].close == 34200
    assert summaries[sym].volume == 30500
    assert summaries[sym].last_ts == t2


@pytest.mark.db
def test_autocommit_daemon_stores_commit_after_reads_visible_to_independent_connection() -> None:
    """Proves reads (`load_us_baskets`, `last_*_bar_times`) do not trap `upsert_*` in INTRANS."""
    url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    settings = Settings.from_env({**os.environ, "DATABASE_URL": url})

    try:
        setup = psycopg.connect(url, autocommit=False)
    except psycopg.OperationalError as exc:
        pytest.skip(f"test database unreachable ({exc}); run `pnpm db:test:prepare`")
    try:
        row = setup.execute("SELECT current_database()").fetchone()
        assert row is not None and row[0] == SAFE_DATABASE_NAME
        setup.execute(TRUNCATE_SQL)
        day = datetime(2030, 1, 2, tzinfo=UTC).date()
        opens_at = datetime(2030, 1, 2, 9, 30, tzinfo=ET).astimezone(UTC)
        closes_at = datetime(2030, 1, 2, 16, 0, tzinfo=ET).astimezone(UTC)
        sym = seed_us_symbol(setup, trading_date=day, is_trading_day=True)
        upsert_market_calendar(
            setup,
            [MarketCalendarRow("us", day, True, opens_at, closes_at, "test")],
        )
        setup.execute(
            "INSERT INTO instrument_groups (code, symbol) VALUES (%s, %s), (%s, %s)",
            (US_UNIVERSE_GROUP, sym, US_REALTIME_GROUP, sym),
        )
        setup.commit()

        delayed_repo = UsBarsRepo(connect=lambda: connect(settings, autocommit=True))
        bars_1m_store = PgRealtimeBarsStore(connect=lambda: connect(settings, autocommit=True))
        try:
            with connect(settings, autocommit=True) as basket_conn:
                realtime_syms, delayed_only_syms = load_us_baskets(basket_conn)
            assert realtime_syms == [sym]
            assert delayed_only_syms == []

            # Perform reads on both daemon repositories before writing.
            assert (
                delayed_repo.session_for("us", datetime(2030, 1, 2, 10, 0, tzinfo=ET)) is not None
            )
            assert delayed_repo.last_bar_times([sym]) == {}
            assert bars_1m_store.last_1m_bar_times([sym]) == {}

            t_15m = datetime(2030, 1, 2, 14, 45, tzinfo=UTC)
            t_1m = datetime(2030, 1, 2, 14, 46, tzinfo=UTC)
            written_15m = delayed_repo.upsert_bars(
                [DelayedBarRow(sym, t_15m, 10000, 10100, 9950, 10050, 500)]
            )
            assert len(written_15m) == 1
            bars_1m_store.upsert_bars_1m([Bar1mRow(sym, t_1m, 10050, 10120, 10040, 10100, 120)])
        finally:
            delayed_repo.close()
            bars_1m_store.close()

        # Verify from a completely independent connection with no manual commit on the stores.
        with psycopg.connect(url, autocommit=True) as reader:
            row_15m = reader.execute(
                "SELECT close FROM ohlcv_15m_delayed WHERE symbol = %s AND ts = %s",
                (sym, t_15m),
            ).fetchone()
            row_1m = reader.execute(
                "SELECT close FROM ohlcv_1m WHERE symbol = %s AND ts = %s",
                (sym, t_1m),
            ).fetchone()
            row_latest = reader.execute(
                "SELECT close, ts FROM latest_prices WHERE symbol = %s",
                (sym,),
            ).fetchone()
        assert row_15m == (10050,)
        assert row_1m == (10100,)
        assert row_latest == (10100, t_1m)
    finally:
        with contextlib.suppress(psycopg.Error):
            setup.rollback()
            setup.execute(TRUNCATE_SQL)
            setup.commit()
        setup.close()

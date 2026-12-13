from __future__ import annotations

from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import psycopg
import pytest
from conftest import seed_us_symbol

from gemtrade_data.international.us_bars_repo import DelayedBarRow, UsBarsRepo
from gemtrade_data.jobs.calendar_markets import MarketCalendarRow, upsert_market_calendar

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

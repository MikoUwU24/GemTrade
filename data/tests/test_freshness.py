from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import psycopg
import pytest
import redis

from gemtrade_data.international.freshness import (
    FRESH_TTL_S,
    Freshness,
    SessionWindow,
)
from gemtrade_data.jobs.calendar_markets import MarketCalendarRow, upsert_market_calendar

ET = ZoneInfo("America/New_York")


def _session_2030_01_02(_market: str, moment: datetime) -> SessionWindow | None:
    opens = datetime(2030, 1, 2, 9, 30, tzinfo=ET).astimezone(UTC)
    closes = datetime(2030, 1, 2, 16, 0, tzinfo=ET).astimezone(UTC)
    if opens <= moment < closes:
        return SessionWindow(opens_at=opens, closes_at=closes)
    return None


@pytest.mark.redis
def test_mark_success_sets_hash_ttl_and_resets_failure_counter(valkey_us: redis.Redis) -> None:
    freshness = Freshness(valkey_us, session_window=_session_2030_01_02)
    as_of = datetime(2030, 1, 2, 14, 15, tzinfo=ET)

    assert freshness.mark_failure("AAPL.US") == 1
    assert valkey_us.get("fresh:fail:AAPL.US") == "1"

    freshness.mark_success("AAPL.US", "delayed", as_of)

    assert valkey_us.hgetall("fresh:AAPL.US") == {
        "class": "delayed",
        "asOf": "2030-01-02T19:15:00Z",
    }
    ttl = valkey_us.ttl("fresh:AAPL.US")
    assert FRESH_TTL_S - 10 <= ttl <= FRESH_TTL_S
    assert valkey_us.get("fresh:fail:AAPL.US") is None
    assert valkey_us.get("market:us:last_ok") == "2030-01-02T19:15:00Z"


@pytest.mark.redis
def test_two_failures_mark_lost_and_one_success_recovers(valkey_us: redis.Redis) -> None:
    freshness = Freshness(valkey_us, session_window=_session_2030_01_02)
    t0 = datetime(2030, 1, 2, 10, 0, tzinfo=ET)
    t1 = datetime(2030, 1, 2, 10, 30, tzinfo=ET)

    freshness.mark_success("AAPL.US", "delayed", t0)
    assert freshness.mark_failure("AAPL.US") == 1
    assert valkey_us.hget("fresh:AAPL.US", "class") == "delayed"

    assert freshness.mark_failure("AAPL.US") == 2
    assert valkey_us.hgetall("fresh:AAPL.US") == {
        "class": "lost",
        "asOf": "2030-01-02T15:00:00Z",
    }
    ttl = valkey_us.ttl("fresh:AAPL.US")
    assert FRESH_TTL_S - 10 <= ttl <= FRESH_TTL_S

    assert freshness.mark_failure("AAPL.US") == 3
    assert valkey_us.hget("fresh:AAPL.US", "class") == "lost"

    freshness.mark_success("AAPL.US", "delayed", t1)
    assert valkey_us.hgetall("fresh:AAPL.US") == {
        "class": "delayed",
        "asOf": "2030-01-02T15:30:00Z",
    }
    assert valkey_us.get("fresh:fail:AAPL.US") is None


@pytest.mark.redis
def test_market_status_degraded_in_session_and_never_degraded_outside(
    valkey_us: redis.Redis,
) -> None:
    freshness = Freshness(valkey_us, session_window=_session_2030_01_02)
    t_ok = datetime(2030, 1, 2, 10, 0, tzinfo=ET)
    freshness.mark_success("AAPL.US", "delayed", t_ok)

    assert freshness.market_status("us", t_ok + timedelta(minutes=29, seconds=59)) == "open"
    assert valkey_us.get("market:us:status") == "open"

    assert freshness.market_status("us", t_ok + timedelta(minutes=30)) == "degraded"
    assert valkey_us.get("market:us:status") == "degraded"

    # Another US symbol succeeding resets the market-level outage timer.
    freshness.mark_success("MSFT.US", "delayed", t_ok + timedelta(minutes=35))
    assert freshness.market_status("us", t_ok + timedelta(minutes=45)) == "open"

    # Outside session (pre-open, post-close, next day closed): never degraded.
    assert freshness.market_status("us", datetime(2030, 1, 2, 9, 29, tzinfo=ET)) == "closed"
    assert valkey_us.get("market:us:status") == "closed"
    assert freshness.market_status("us", datetime(2030, 1, 2, 16, 0, tzinfo=ET)) == "closed"
    assert valkey_us.get("market:us:status") == "closed"
    assert freshness.market_status("us", datetime(2030, 1, 3, 12, 0, tzinfo=ET)) == "closed"
    assert valkey_us.get("market:us:status") == "closed"


@pytest.mark.db
@pytest.mark.redis
def test_market_status_uses_trading_calendar_early_close_and_holiday(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    holiday = datetime(2030, 11, 28, tzinfo=UTC).date()
    early_day = datetime(2030, 11, 29, tzinfo=UTC).date()
    upsert_market_calendar(
        db_conn,
        [
            MarketCalendarRow("us", holiday, False, None, None, "test"),
            MarketCalendarRow(
                "us",
                early_day,
                True,
                datetime(2030, 11, 29, 9, 30, tzinfo=ET).astimezone(UTC),
                datetime(2030, 11, 29, 13, 0, tzinfo=ET).astimezone(UTC),
                "test",
            ),
        ],
    )
    freshness = Freshness(valkey_us, conn=db_conn)
    freshness.mark_success("AAPL.US", "delayed", datetime(2030, 11, 29, 10, 0, tzinfo=ET))

    # Holiday is always closed, never degraded.
    assert freshness.market_status("us", datetime(2030, 11, 28, 12, 0, tzinfo=ET)) == "closed"
    # During early close session: degraded after 30 min.
    assert freshness.market_status("us", datetime(2030, 11, 29, 10, 30, tzinfo=ET)) == "degraded"
    # At/after 13:00 ET early close: closed, never degraded.
    assert freshness.market_status("us", datetime(2030, 11, 29, 13, 0, tzinfo=ET)) == "closed"
    assert freshness.market_status("us", datetime(2030, 11, 29, 14, 0, tzinfo=ET)) == "closed"

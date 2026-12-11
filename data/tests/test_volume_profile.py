from datetime import UTC, date, datetime, timedelta

import psycopg
import pytest

from gemtrade_data.jobs.volume_profile import VOLUME_PROFILE_SESSIONS, compute_volume_profiles

VN_OFFSET = timedelta(hours=7)
FIRST_DAY = date(2030, 1, 7)
RUN_DATE = date(2030, 3, 1)


def _vn_ts(day: date, hour: int, minute: int) -> datetime:
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=UTC) - VN_OFFSET


def _bar(conn: psycopg.Connection, symbol: str, ts: datetime, volume: int) -> None:
    conn.execute(
        "INSERT INTO ohlcv_1m (symbol, ts, open, high, low, close, volume)"
        " VALUES (%s, %s, 100, 100, 100, 100, %s)",
        (symbol, ts, volume),
    )


def _instruments(conn: psycopg.Connection, *symbols: str) -> None:
    for symbol in symbols:
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, kind, name, price_scale)"
            " VALUES (%s, 'HOSE', 'stock', %s, 0)",
            (symbol, symbol),
        )


def _sessions(count: int) -> list[date]:
    days: list[date] = []
    day = FIRST_DAY
    while len(days) < count:
        if day.weekday() < 5:
            days.append(day)
        day += timedelta(days=1)
    return days


@pytest.mark.db
def test_profile_averages_cumulative_volume_per_5_minute_mark(db_conn: psycopg.Connection) -> None:
    _instruments(db_conn, "WVPA", "WVPB")
    days = _sessions(VOLUME_PROFILE_SESSIONS)
    for index, day in enumerate(days):
        # 09:00 bar 1.000 every day; 09:07 bar alternates 2.000 / 3.000 → average 2.500.
        _bar(db_conn, "WVPA", _vn_ts(day, 9, 0), 1_000)
        _bar(db_conn, "WVPA", _vn_ts(day, 9, 7), 2_000 if index % 2 == 0 else 3_000)
    for day in days[1:]:  # 19 sessions only: no profile
        _bar(db_conn, "WVPB", _vn_ts(day, 9, 0), 500)

    outcome = compute_volume_profiles(db_conn, RUN_DATE)

    rows = dict(
        db_conn.execute(
            "SELECT minute_of_session, avg_cum_volume FROM volume_profiles"
            " WHERE symbol = 'WVPA' AND minute_of_session IN (0, 5, 10, 345)"
        ).fetchall()
    )
    assert rows == {0: 1_000, 5: 3_500, 10: 3_500, 345: 3_500}
    count_b = db_conn.execute(
        "SELECT count(*) FROM volume_profiles WHERE symbol = 'WVPB'"
    ).fetchone()
    assert count_b == (0,)
    assert outcome.detail["sessions"] == VOLUME_PROFILE_SESSIONS

    again = compute_volume_profiles(db_conn, RUN_DATE)
    assert again.rows == outcome.rows


@pytest.mark.db
def test_fewer_than_20_sessions_clears_the_profile(db_conn: psycopg.Connection) -> None:
    db_conn.execute("INSERT INTO volume_profiles VALUES ('OLD', 0, 1, 20, '2030-01-01')")
    _instruments(db_conn, "WVPA")
    _bar(db_conn, "WVPA", _vn_ts(FIRST_DAY, 9, 0), 1_000)

    outcome = compute_volume_profiles(db_conn, RUN_DATE)

    assert outcome.rows == 0
    assert db_conn.execute("SELECT count(*) FROM volume_profiles").fetchone() == (0,)

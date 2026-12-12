import json
import os
from collections.abc import Iterator
from datetime import date
from pathlib import Path

import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, TRUNCATE_SQL

from gemtrade_data import cli
from gemtrade_data.adapters.base import SourceAuthError, SourceQuotaError, SourceUnavailable
from gemtrade_data.config import Settings
from gemtrade_data.contracts import ForeignFlow
from gemtrade_data.jobs import foreign_flows
from gemtrade_data.jobs.foreign_flows import backfill_foreign_flows, sync_foreign_flows
from gemtrade_data.realtime.dnse_budget import BudgetExhaustedError
from gemtrade_data.realtime.dnse_foreign import map_foreign_row

pytestmark = pytest.mark.db
FIXTURE = Path(__file__).parent / "fixtures" / "dnse" / "foreign_trading_fpt.json"
ROW = json.loads(FIXTURE.read_text(encoding="utf-8"))["foreigners"][0]
DAY = date(2026, 12, 11)
MONDAY = date(2026, 12, 14)


@pytest.fixture
def seeded(db_conn: psycopg.Connection) -> Iterator[psycopg.Connection]:
    db_conn.execute(
        "INSERT INTO instruments (symbol, exchange, kind, status, price_scale) VALUES "
        "('FPT','HOSE','stock','listed',0), ('ACV','UPCOM','stock','listed',0), "
        "('SHS','HNX','stock','listed',0), ('VNINDEX','INDEX','index','listed',0), "
        "('OLD','HOSE','stock','delisted',0), ('ETF','HOSE','etf','listed',0)"
    )
    db_conn.execute(
        "INSERT INTO trading_calendar (date, is_trading_day, source) VALUES "
        "('2026-12-11', true, 'fixture'), ('2026-12-12', false, 'fixture'), "
        "('2026-12-14', true, 'fixture'), ('2026-12-15', true, 'fixture')"
    )
    db_conn.commit()
    try:
        yield db_conn
    finally:
        db_conn.rollback()
        db_conn.execute(TRUNCATE_SQL)
        db_conn.commit()


def _snapshot(symbol: str, day: date) -> ForeignFlow:
    return map_foreign_row({**ROW, "symbol": symbol, "time": f"{day}T15:33:09.657+07:00"})


def test_pacing_includes_time_already_spent_in_http(monkeypatch: pytest.MonkeyPatch) -> None:
    now = 0.0
    starts = []

    def advance(seconds: float) -> None:
        nonlocal now
        now += seconds

    def fake_call(client: object, symbol: str, day: date) -> None:
        starts.append(now)
        advance(1.1)

    monkeypatch.setattr(foreign_flows, "build_dnse_client", lambda settings: object())
    monkeypatch.setattr(foreign_flows, "fetch_foreign_day", fake_call)
    fetch = foreign_flows.build_foreign_fetch(
        Settings.from_env({"DATABASE_URL": DEFAULT_TEST_DATABASE_URL}),
        monotonic=lambda: now,
        wait=advance,
    )
    fetch("FPT", DAY)
    fetch("SHS", DAY)
    fetch("FPT", MONDAY)
    assert starts == pytest.approx([0, 3.6, 7.2])


def test_non_trading_day_spends_no_quota(seeded: psycopg.Connection) -> None:
    def fetch(symbol: str, day: date) -> ForeignFlow:
        raise AssertionError(f"no request expected for {symbol} {day}")

    outcome = sync_foreign_flows(seeded, fetch=fetch, day=date(2026, 12, 12))
    assert (outcome.rows, outcome.status, outcome.detail) == (
        0,
        "success",
        {"skipped": "not_trading_day"},
    )


def test_rejects_non_stock_before_fetch(seeded: psycopg.Connection) -> None:
    with pytest.raises(ValueError, match="VNINDEX"):
        sync_foreign_flows(seeded, fetch=_snapshot, day=DAY, symbols=["VNINDEX"])


def test_upsert_is_idempotent(seeded: psycopg.Connection) -> None:
    sync_foreign_flows(seeded, fetch=_snapshot, day=DAY, symbols=["FPT"])
    second = map_foreign_row(
        {
            **ROW,
            "totalBuyVolume": "1",
            "totalBuyTradedAmount": "47000",
            "totalSellVolume": "3",
            "totalSellTradedAmount": "140000",
            "foreignerOrderLimitQuantity": None,
        }
    )
    result = sync_foreign_flows(
        seeded, fetch=lambda symbol, day: second, day=DAY, symbols=["FPT", "FPT"]
    )
    rows = seeded.execute(
        "SELECT symbol,date,buy_volume,buy_value,sell_volume,sell_value,room_remaining,source"
        " FROM foreign_flows_daily"
    ).fetchall()
    assert rows == [("FPT", DAY, 1, 47_000, 3, 140_000, None, "dnse")]
    assert result.rows == 1 and result.status == "success"


def test_no_snapshot_is_a_successful_empty_day(seeded: psycopg.Connection) -> None:
    result = sync_foreign_flows(
        seeded, fetch=lambda symbol, day: None, day=date(2026, 4, 1), symbols=["FPT"]
    )
    assert result.rows == 0 and result.status == "success"
    assert result.detail["empty"] == 1
    assert not seeded.execute("SELECT 1 FROM foreign_flows_daily").fetchone()


def test_default_list_continues_past_an_unavailable_stock(seeded: psycopg.Connection) -> None:
    calls = []

    def fetch(symbol: str, day: date) -> ForeignFlow:
        calls.append(symbol)
        if symbol == "FPT":
            raise SourceUnavailable("offline")
        return _snapshot(symbol, day)

    result = sync_foreign_flows(seeded, fetch=fetch, day=DAY)
    assert calls == ["ACV", "FPT", "SHS"]
    assert result.rows == 2 and result.status == "partial"
    assert result.detail["failed"] == 1
    assert seeded.execute(
        "SELECT symbol,room_remaining FROM foreign_flows_daily ORDER BY symbol"
    ).fetchall() == [("ACV", 438_460_750), ("SHS", 438_460_750)]


def test_source_outage_fails_the_job(seeded: psycopg.Connection) -> None:
    def outage(symbol: str, day: date) -> ForeignFlow:
        raise SourceUnavailable("offline")

    result = sync_foreign_flows(seeded, fetch=outage, day=DAY)
    assert result.status == "failed" and result.detail["failed"] == 3


def test_backfill_only_visits_trading_dates_in_range(seeded: psycopg.Connection) -> None:
    result = backfill_foreign_flows(seeded, fetch=_snapshot, start=DAY, end=MONDAY, symbols=["FPT"])
    assert result.rows == 2
    assert seeded.execute("SELECT date FROM foreign_flows_daily ORDER BY date").fetchall() == [
        (DAY,),
        (MONDAY,),
    ]


def test_budget_exhaustion_stops_backfill_and_names_resume_point(
    seeded: psycopg.Connection,
) -> None:
    calls = []

    def exhausted(symbol: str, day: date) -> ForeignFlow:
        calls.append((symbol, day))
        if symbol == "FPT":
            raise BudgetExhaustedError("hour spent")
        return _snapshot(symbol, day)

    result = backfill_foreign_flows(seeded, fetch=exhausted, start=DAY, end=MONDAY)
    assert calls == [("ACV", DAY), ("FPT", DAY)]
    assert result.status == "partial" and result.rows == 1
    assert result.detail["resume"] == (
        "--date 2026-12-11 --symbols FPT,SHS; then --backfill-from 2026-12-14 --date 2026-12-14"
    )
    assert seeded.execute("SELECT symbol FROM foreign_flows_daily").fetchall() == [("ACV",)]


def test_resume_on_the_last_day_keeps_explicit_symbols_only_for_that_day(
    seeded: psycopg.Connection,
) -> None:
    def exhausted(symbol: str, day: date) -> ForeignFlow:
        if day == MONDAY and symbol == "SHS":
            raise BudgetExhaustedError("hour spent")
        return _snapshot(symbol, day)

    result = backfill_foreign_flows(
        seeded, fetch=exhausted, start=DAY, end=MONDAY, symbols=["FPT", "SHS"]
    )
    assert result.detail["resume"] == "--date 2026-12-14 --symbols SHS"


def test_resume_for_later_days_repeats_explicit_symbols(seeded: psycopg.Connection) -> None:
    def exhausted(symbol: str, day: date) -> ForeignFlow:
        if day == DAY and symbol == "SHS":
            raise BudgetExhaustedError("hour spent")
        return _snapshot(symbol, day)

    result = backfill_foreign_flows(
        seeded, fetch=exhausted, start=DAY, end=MONDAY, symbols=["FPT", "SHS"]
    )
    assert result.detail["resume"] == (
        "--date 2026-12-11 --symbols SHS; "
        "then --backfill-from 2026-12-14 --date 2026-12-14 --symbols FPT,SHS"
    )


def test_source_quota_refusal_stops_like_the_local_budget(seeded: psycopg.Connection) -> None:
    calls = []

    def refused(symbol: str, day: date) -> ForeignFlow:
        calls.append(symbol)
        if symbol == "FPT":
            raise SourceQuotaError("DNSE returned HTTP 429")
        return _snapshot(symbol, day)

    result = sync_foreign_flows(seeded, fetch=refused, day=DAY)
    assert calls == ["ACV", "FPT"]
    assert result.status == "partial" and result.rows == 1
    assert result.detail["resume"] == "--date 2026-12-11 --symbols FPT,SHS"
    assert result.detail["failed"] == 0


def test_completed_batch_survives_auth_failure(seeded: psycopg.Connection) -> None:
    seeded.execute(
        "INSERT INTO instruments(symbol,exchange,kind,price_scale) "
        "SELECT 'T' || n,'HOSE','stock',0 FROM generate_series(100,300) n"
    )
    seeded.commit()
    symbols = [f"T{number}" for number in range(100, 301)]

    def fetch(symbol: str, day: date) -> ForeignFlow:
        if symbol == "T300":
            raise SourceAuthError("expired")
        return _snapshot(symbol, day)

    with pytest.raises(SourceAuthError):
        sync_foreign_flows(seeded, fetch=fetch, day=DAY, symbols=symbols)
    seeded.rollback()
    assert seeded.execute("SELECT count(*) FROM foreign_flows_daily").fetchone() == (200,)


def test_cli_records_backfill_and_normalizes_symbols(
    seeded: psycopg.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(
        "DATABASE_URL", os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    )
    monkeypatch.setattr(cli, "build_foreign_fetch", lambda settings: _snapshot)
    assert (
        cli.main(
            [
                "sync-foreign-flows",
                "--date",
                str(MONDAY),
                "--backfill-from",
                str(DAY),
                "--symbols",
                " fpt, shs",
            ]
        )
        == 0
    )
    assert seeded.execute("SELECT job,partition,rows,status FROM job_runs").fetchall() == [
        ("foreign_flows", "2026-12-11..2026-12-14", 4, "success")
    ]

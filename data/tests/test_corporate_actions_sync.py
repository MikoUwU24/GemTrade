from collections.abc import Sequence
from datetime import date

import psycopg
import pytest

from gemtrade_data.adapters.base import SourceUnavailable
from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.jobs.corporate_actions import (
    CorporateSource,
    Observation,
    upsert_observations,
)
from gemtrade_data.jobs.corporate_actions_sync import sync_corporate_actions


class FakeEventSource:
    def __init__(
        self,
        name: CorporateSource,
        rows: list[Observation] | None = None,
        *,
        error: Exception | None = None,
        skipped: int = 0,
    ) -> None:
        self.name = name
        self._rows = rows or []
        self._error = error
        self.last_skipped = skipped

    def fetch(self, symbols: Sequence[str], since: date) -> list[Observation]:
        if self._error is not None:
            raise self._error
        allowed = set(symbols)
        return [r for r in self._rows if r.symbol in allowed and r.ex_date >= since]


def _cash_obs(
    source: CorporateSource,
    symbol: str,
    cash: int,
    *,
    record_date: date = date(2026, 11, 28),
) -> Observation:
    return Observation(
        source=source,
        symbol=symbol,
        kind="cash_dividend",
        ex_date=date(2026, 11, 27),
        record_date=record_date,
        payment_date=date(2026, 12, 10),
        cash_per_share=cash,
        ratio_numerator=None,
        ratio_denominator=None,
        raw={"symbol": symbol, "cash": cash},
    )


@pytest.mark.db
def test_sync_applies_dnse_single_source_and_preserves_manual_override(
    db_conn: psycopg.Connection,
) -> None:
    upsert_instruments(
        db_conn,
        [
            InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0),
            InstrumentInfo("VNM", "HOSE", "Vinamilk", "stock", 0),
        ],
    )
    upsert_observations(db_conn, [_cash_obs("manual", "VNM", 1200)])
    dnse = FakeEventSource("dnse", [_cash_obs("dnse", "FPT", 1000), _cash_obs("dnse", "VNM", 1000)])
    outcome = sync_corporate_actions(db_conn, [dnse], today=date(2026, 11, 24))
    assert outcome.status == "success"
    assert outcome.detail["actions_single_source"] == 1
    assert outcome.detail["alerts"] == []
    vnm = db_conn.execute(
        "SELECT status, cash_per_share FROM corporate_actions WHERE symbol = 'VNM'"
    ).fetchone()
    assert vnm == ("manual", 1200)


@pytest.mark.db
def test_failing_dnse_source_records_partial_without_crashing(
    db_conn: psycopg.Connection,
) -> None:
    upsert_instruments(db_conn, [InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)])
    dnse = FakeEventSource("dnse", error=SourceUnavailable("dnse down"))
    outcome = sync_corporate_actions(db_conn, [dnse], today=date(2026, 11, 24))
    assert outcome.status == "failed"
    assert len(outcome.detail["source_errors"]) == 1


@pytest.mark.db
def test_sync_skips_an_invalid_observation_with_an_alert_and_keeps_the_valid_rows(
    db_conn: psycopg.Connection,
) -> None:
    """A record date before the ex-date breaks a DB CHECK; it must not roll back the other rows."""
    upsert_instruments(
        db_conn,
        [
            InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0),
            InstrumentInfo("VNM", "HOSE", "Vinamilk", "stock", 0),
        ],
    )
    dnse = FakeEventSource(
        "dnse",
        [
            _cash_obs("dnse", "FPT", 1000),
            _cash_obs("dnse", "VNM", 1000, record_date=date(2026, 11, 20)),
        ],
    )
    outcome = sync_corporate_actions(db_conn, [dnse], today=date(2026, 11, 24))
    assert outcome.status == "partial"
    assert outcome.detail["alerts"] == [
        {"symbol": "VNM", "ex_date": "2026-11-27", "reason": "invalid_record_date"}
    ]
    landed = db_conn.execute("SELECT symbol FROM corporate_actions ORDER BY symbol").fetchall()
    assert landed == [("FPT",)]
    observed = db_conn.execute(
        "SELECT symbol FROM corporate_action_observations ORDER BY symbol"
    ).fetchall()
    assert observed == [("FPT",)]


@pytest.mark.db
def test_sync_records_rows_a_source_could_not_parse_in_the_run_detail(
    db_conn: psycopg.Connection,
) -> None:
    upsert_instruments(db_conn, [InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)])
    dnse = FakeEventSource("dnse", [_cash_obs("dnse", "FPT", 1000)], skipped=3)
    outcome = sync_corporate_actions(db_conn, [dnse], today=date(2026, 11, 24))
    assert outcome.detail["source_skipped"] == {"dnse": 3}

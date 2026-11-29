from datetime import date
from pathlib import Path

import psycopg
import pytest

from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.jobs.corporate_actions import (
    read_corporate_actions,
    reconcile_corporate_actions,
    upsert_observations,
)

FIXTURE = Path(__file__).parent / "fixtures" / "corporate_actions.csv"


def test_read_corporate_actions_parses_fixture() -> None:
    rows = read_corporate_actions(FIXTURE)
    assert len(rows) == 2
    assert rows[0].symbol == "FPT"
    assert rows[0].cash_per_share == 1500
    assert rows[0].source == "manual"
    assert rows[1].symbol == "VNM"
    assert rows[1].ratio_numerator == 1
    assert rows[1].ratio_denominator == 5


def test_read_corporate_actions_errors_name_line_and_column(tmp_path: Path) -> None:
    bad = tmp_path / "bad.csv"
    bad.write_text(
        "symbol,kind,ex_date,record_date,payment_date,cash_per_share,ratio_numerator,ratio_denominator,note\n"
        "FPT,cash_dividend,not-a-date,2026-11-25,2026-12-05,1500,,,bad\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match=r"line 2.*ex_date"):
        read_corporate_actions(bad)


def test_read_corporate_actions_rejects_a_kind_the_db_cannot_store(tmp_path: Path) -> None:
    """rights_issue/split pass no DB CHECK; reject them with a line/column error, not psycopg's."""
    bad = tmp_path / "rights.csv"
    bad.write_text(
        "symbol,kind,ex_date,record_date,payment_date,cash_per_share,ratio_numerator,ratio_denominator,note\n"
        "FPT,cash_dividend,2026-11-24,2026-11-25,2026-12-05,1500,,,ok\n"
        "VNM,rights_issue,2026-11-24,2026-11-25,,,1,5,rights\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match=r"line 3 column kind: unknown kind 'rights_issue'"):
        read_corporate_actions(bad)


@pytest.mark.db
def test_import_persists_the_csv_note_on_the_action(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    upsert_instruments(db_conn, [InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)])
    csv_path = tmp_path / "note.csv"
    csv_path.write_text(
        "symbol,kind,ex_date,record_date,payment_date,cash_per_share,ratio_numerator,ratio_denominator,note\n"
        "FPT,cash_dividend,2026-11-24,2026-11-25,2026-12-05,1500,,,  Nghị quyết HĐQT 12/2026  \n",
        encoding="utf-8",
    )
    rows = read_corporate_actions(csv_path)
    upsert_observations(db_conn, rows)
    reconcile_corporate_actions(db_conn, [(r.symbol, r.kind, r.ex_date) for r in rows])
    note = db_conn.execute(
        "SELECT note FROM corporate_actions WHERE symbol = 'FPT' AND ex_date = '2026-11-24'"
    ).fetchone()
    assert note == ("Nghị quyết HĐQT 12/2026",)


@pytest.mark.db
def test_import_reconcile_and_applied_guard(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    upsert_instruments(
        db_conn,
        [
            InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0),
            InstrumentInfo("VNM", "HOSE", "Vinamilk", "stock", 0),
        ],
    )
    rows = read_corporate_actions(FIXTURE)
    upsert_observations(db_conn, rows)
    outcome = reconcile_corporate_actions(db_conn, [(r.symbol, r.kind, r.ex_date) for r in rows])
    assert outcome.status == "success"
    row = db_conn.execute(
        "SELECT cash_per_share, status, source FROM corporate_actions "
        "WHERE symbol = 'FPT' AND ex_date = '2026-11-24'"
    ).fetchone()
    assert row == (1500, "manual", "manual")

    updated_csv = tmp_path / "update.csv"
    updated_csv.write_text(
        "symbol,kind,ex_date,record_date,payment_date,cash_per_share,ratio_numerator,ratio_denominator,note\n"
        "FPT,cash_dividend,2026-11-24,2026-11-25,2026-12-05,2000,,,revised\n",
        encoding="utf-8",
    )
    updated_rows = read_corporate_actions(updated_csv)
    upsert_observations(db_conn, updated_rows)
    outcome2 = reconcile_corporate_actions(
        db_conn, [(r.symbol, r.kind, r.ex_date) for r in updated_rows]
    )
    assert outcome2.status == "success"
    row2 = db_conn.execute(
        "SELECT cash_per_share FROM corporate_actions "
        "WHERE symbol = 'FPT' AND ex_date = '2026-11-24'"
    ).fetchone()
    assert row2 == (2000,)

    db_conn.execute(
        "UPDATE corporate_actions SET applied_at = now() "
        "WHERE symbol = 'FPT' AND ex_date = '2026-11-24'"
    )
    reverted_rows = read_corporate_actions(FIXTURE)
    upsert_observations(db_conn, [reverted_rows[0]])
    outcome3 = reconcile_corporate_actions(db_conn, [("FPT", "cash_dividend", date(2026, 11, 24))])
    assert outcome3.status == "partial"
    assert any(a["reason"] == "changed_after_apply" for a in outcome3.detail["alerts"])
    row3 = db_conn.execute(
        "SELECT cash_per_share FROM corporate_actions "
        "WHERE symbol = 'FPT' AND ex_date = '2026-11-24'"
    ).fetchone()
    assert row3 == (2000,)

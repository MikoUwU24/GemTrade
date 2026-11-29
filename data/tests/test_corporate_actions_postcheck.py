from datetime import date

import psycopg
import pytest

from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.jobs.corporate_actions_postcheck import postcheck_corporate_actions


def _seed_trading_days(conn: psycopg.Connection) -> None:
    for d in (date(2026, 11, 25), date(2026, 11, 26), date(2026, 11, 27), date(2026, 11, 30)):
        conn.execute(
            "INSERT INTO trading_calendar (date, is_trading_day, source) VALUES (%s, true, 'test') "
            "ON CONFLICT (date) DO UPDATE SET is_trading_day = true",
            (d,),
        )


@pytest.mark.db
def test_postcheck_matches_fpt_adjustment_and_flags_a_wrong_ratio(
    db_conn: psycopg.Connection,
) -> None:
    _seed_trading_days(db_conn)
    upsert_instruments(
        db_conn,
        [
            InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0),
            InstrumentInfo("DXP", "HNX", "DXP", "stock", 0),
        ],
    )
    db_conn.execute(
        """
        INSERT INTO corporate_actions (
            symbol, kind, ex_date, record_date, payment_date,
            cash_per_share, status, source, applied_at
        )
        VALUES ('FPT', 'cash_dividend', '2026-11-27', '2026-11-27', '2026-12-05',
                1000, 'confirmed', 'dnse', now())
        """
    )
    db_conn.execute(
        """
        INSERT INTO adjustment_events (
            symbol, detected_on, ref_date, old_close, new_close, factor, source
        )
        VALUES ('FPT', '2026-11-27', '2026-11-26', 44500, 43500, 0.977528, 'dnse_lightspeed')
        """
    )
    ok = postcheck_corporate_actions(db_conn, today=date(2026, 11, 28))
    assert ok.status == "success"
    assert ok.detail["alerts"] == []

    db_conn.execute(
        """
        INSERT INTO corporate_actions (
            symbol, kind, ex_date, record_date,
            ratio_numerator, ratio_denominator, status, source, applied_at
        )
        VALUES ('DXP', 'stock_dividend', '2026-11-27', '2026-11-27',
                3, 20, 'confirmed', 'dnse', now())
        """
    )
    db_conn.execute(
        """
        INSERT INTO adjustment_events (
            symbol, detected_on, ref_date, old_close, new_close, factor, source
        )
        VALUES ('DXP', '2026-11-27', '2026-11-26', 23000, 21000, 0.913043, 'dnse_lightspeed')
        """
    )
    bad = postcheck_corporate_actions(db_conn, today=date(2026, 11, 28))
    assert bad.status == "partial"
    assert any(
        a["reason"] == "ratio_mismatch" and a["symbol"] == "DXP" for a in bad.detail["alerts"]
    )


@pytest.mark.db
def test_postcheck_flags_missing_adjustment_two_sessions_after_ex_date(
    db_conn: psycopg.Connection,
) -> None:
    _seed_trading_days(db_conn)
    upsert_instruments(db_conn, [InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)])
    db_conn.execute(
        """
        INSERT INTO corporate_actions (
            symbol, kind, ex_date, record_date, payment_date,
            cash_per_share, status, source, applied_at
        )
        VALUES ('FPT', 'cash_dividend', '2026-11-25', '2026-11-25', '2026-12-05',
                1000, 'confirmed', 'dnse', now())
        """
    )
    outcome = postcheck_corporate_actions(db_conn, today=date(2026, 11, 30))
    assert outcome.status == "partial"
    assert any(
        a["reason"] == "missing_adjustment" and a["symbol"] == "FPT"
        for a in outcome.detail["alerts"]
    )


@pytest.mark.db
def test_postcheck_checks_a_cash_dividend_from_its_ex_date_before_it_is_paid(
    db_conn: psycopg.Connection,
) -> None:
    """Cash is applied on the payment date, often > 30 days after the ex-date; check it on time."""
    _seed_trading_days(db_conn)
    upsert_instruments(db_conn, [InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)])
    db_conn.execute(
        """
        INSERT INTO corporate_actions (
            symbol, kind, ex_date, record_date, payment_date,
            cash_per_share, status, source
        )
        VALUES ('FPT', 'cash_dividend', '2026-11-27', '2026-11-27', '2027-02-02',
                1000, 'single_source', 'dnse')
        """
    )
    db_conn.execute(
        """
        INSERT INTO adjustment_events (
            symbol, detected_on, ref_date, old_close, new_close, factor, source
        )
        VALUES ('FPT', '2026-11-27', '2026-11-26', 44500, 42500, 0.955056, 'dnse_lightspeed')
        """
    )
    outcome = postcheck_corporate_actions(db_conn, today=date(2026, 11, 28))
    assert outcome.detail["checked"] == 1
    assert [a["reason"] for a in outcome.detail["alerts"]] == ["ratio_mismatch"]


@pytest.mark.db
def test_postcheck_skips_conflicting_actions(db_conn: psycopg.Connection) -> None:
    _seed_trading_days(db_conn)
    upsert_instruments(db_conn, [InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)])
    db_conn.execute(
        """
        INSERT INTO corporate_actions (
            symbol, kind, ex_date, record_date, payment_date,
            cash_per_share, status, source
        )
        VALUES ('FPT', 'cash_dividend', '2026-11-27', '2026-11-27', '2027-02-02',
                1000, 'conflict', 'dnse')
        """
    )
    outcome = postcheck_corporate_actions(db_conn, today=date(2026, 11, 28))
    assert outcome.detail["checked"] == 0

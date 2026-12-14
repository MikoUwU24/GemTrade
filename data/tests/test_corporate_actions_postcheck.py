from datetime import date

import psycopg
import pytest

from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.jobs.corporate_actions_postcheck import postcheck_corporate_actions


def _seed_trading_days(conn: psycopg.Connection) -> None:
    for d in (date(2026, 11, 25), date(2026, 11, 26), date(2026, 11, 27), date(2026, 11, 30)):
        conn.execute(
            "INSERT INTO trading_calendar (market, date, is_trading_day, source) "
            "VALUES ('vn', %s, true, 'test') "
            "ON CONFLICT (market, date) DO UPDATE SET is_trading_day = true",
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


def _seed_cash_dividend_case(
    conn: psycopg.Connection, *, symbol: str, old_close: int, new_close: int, cash: int
) -> None:
    conn.execute(
        """
        INSERT INTO corporate_actions (
            symbol, kind, ex_date, record_date, payment_date,
            cash_per_share, status, source
        )
        VALUES (%s, 'cash_dividend', '2026-11-27', '2026-11-27', '2026-12-05',
                %s, 'single_source', 'dnse')
        """,
        (symbol, cash),
    )
    conn.execute(
        """
        INSERT INTO adjustment_events (
            symbol, detected_on, ref_date, old_close, new_close, factor, source
        )
        VALUES (%s, '2026-11-27', '2026-11-26', %s, %s, 0.98, 'dnse_lightspeed')
        """,
        (symbol, old_close, new_close),
    )


@pytest.mark.db
@pytest.mark.parametrize(
    ("old_close", "new_close", "cash", "should_alert"),
    [
        # 40,000 VND HOSE stock: tick 50. Recorded 1,000 but the real adjustment was 920.
        (40000, 39080, 1000, True),
        (40000, 39050, 1000, False),
        # 8,000 VND HOSE stock: tick 10. Recorded 500, real adjustment 450.
        (8000, 7550, 500, True),
        (8000, 7510, 500, False),
    ],
)
def test_postcheck_uses_the_hose_stock_tick_band_of_the_price(
    db_conn: psycopg.Connection,
    old_close: int,
    new_close: int,
    cash: int,
    should_alert: bool,
) -> None:
    _seed_trading_days(db_conn)
    upsert_instruments(db_conn, [InstrumentInfo("HSG", "HOSE", "Hoa Sen", "stock", 0)])
    _seed_cash_dividend_case(
        db_conn, symbol="HSG", old_close=old_close, new_close=new_close, cash=cash
    )
    outcome = postcheck_corporate_actions(db_conn, today=date(2026, 11, 28))
    reasons = [a["reason"] for a in outcome.detail["alerts"]]
    assert reasons == (["ratio_mismatch"] if should_alert else [])


@pytest.mark.db
def test_postcheck_uses_the_etf_ticks_for_an_etf(db_conn: psycopg.Connection) -> None:
    """HOSE ETF ticks are 10 at every price; the stock band at 40,000 would be 50."""
    _seed_trading_days(db_conn)
    upsert_instruments(db_conn, [InstrumentInfo("E1VFVN30", "HOSE", "ETF VN30", "etf", 0)])
    _seed_cash_dividend_case(
        db_conn, symbol="E1VFVN30", old_close=40000, new_close=39030, cash=1000
    )
    outcome = postcheck_corporate_actions(db_conn, today=date(2026, 11, 28))
    assert [a["reason"] for a in outcome.detail["alerts"]] == ["ratio_mismatch"]


@pytest.mark.db
def test_postcheck_raises_when_the_rule_set_on_the_ex_date_has_no_ticks(
    db_conn: psycopg.Connection,
) -> None:
    _seed_trading_days(db_conn)
    upsert_instruments(db_conn, [InstrumentInfo("HSG", "HOSE", "Hoa Sen", "stock", 0)])
    db_conn.execute(
        """
        INSERT INTO market_rule_sets (scope, effective_from, params)
        VALUES ('HOSE', '2026-11-01', '{"lotSize":100,"bandBps":700,"settlementDays":2}')
        """
    )
    _seed_cash_dividend_case(db_conn, symbol="HSG", old_close=40000, new_close=39000, cash=1000)
    with pytest.raises(LookupError, match=r"tickSizes\.stock"):
        postcheck_corporate_actions(db_conn, today=date(2026, 11, 28))


@pytest.mark.db
def test_postcheck_reads_the_rule_set_effective_on_the_ex_date(
    db_conn: psycopg.Connection,
) -> None:
    """A rule set that starts after the ex-date must not change the tolerance."""
    _seed_trading_days(db_conn)
    upsert_instruments(db_conn, [InstrumentInfo("HSG", "HOSE", "Hoa Sen", "stock", 0)])
    db_conn.execute(
        """
        INSERT INTO market_rule_sets (scope, effective_from, params)
        VALUES ('HOSE', '2026-11-28',
                '{"lotSize":100,"bandBps":700,"settlementDays":2,
                  "tickSizes":{"stock":[{"minPrice":0,"tick":1000}],
                               "etf":[{"minPrice":0,"tick":1000}]}}')
        """
    )
    _seed_cash_dividend_case(db_conn, symbol="HSG", old_close=40000, new_close=39080, cash=1000)
    outcome = postcheck_corporate_actions(db_conn, today=date(2026, 11, 28))
    assert [a["reason"] for a in outcome.detail["alerts"]] == ["ratio_mismatch"]


@pytest.mark.db
def test_postcheck_takes_ticks_from_the_rule_set_not_a_hardcoded_hose_table(
    db_conn: psycopg.Connection,
) -> None:
    """A rule set in force on the ex-date with a flat 100 tick must widen the 40,000 tolerance."""
    _seed_trading_days(db_conn)
    upsert_instruments(db_conn, [InstrumentInfo("HSG", "HOSE", "Hoa Sen", "stock", 0)])
    db_conn.execute(
        """
        INSERT INTO market_rule_sets (scope, effective_from, params)
        VALUES ('HOSE', '2026-11-01',
                '{"lotSize":100,"bandBps":700,"settlementDays":2,
                  "tickSizes":{"stock":[{"minPrice":0,"tick":100}],
                               "etf":[{"minPrice":0,"tick":100}]}}')
        """
    )
    _seed_cash_dividend_case(db_conn, symbol="HSG", old_close=40000, new_close=39080, cash=1000)
    outcome = postcheck_corporate_actions(db_conn, today=date(2026, 11, 28))
    assert outcome.detail["alerts"] == []


@pytest.mark.db
@pytest.mark.parametrize(("new_close", "should_alert"), [(20050, False), (20051, True)])
def test_postcheck_stock_dividend_tolerance_is_exact_at_the_tick_boundary(
    db_conn: psycopg.Connection, new_close: int, should_alert: bool
) -> None:
    """23,000 at 3:20 → 20,000; tick 50 on HOSE, so 20,050 is inside and 20,051 is outside."""
    _seed_trading_days(db_conn)
    upsert_instruments(db_conn, [InstrumentInfo("DXG", "HOSE", "Dat Xanh", "stock", 0)])
    db_conn.execute(
        """
        INSERT INTO corporate_actions (
            symbol, kind, ex_date, record_date,
            ratio_numerator, ratio_denominator, status, source
        )
        VALUES ('DXG', 'stock_dividend', '2026-11-27', '2026-11-27', 3, 20, 'single_source', 'dnse')
        """
    )
    db_conn.execute(
        """
        INSERT INTO adjustment_events (
            symbol, detected_on, ref_date, old_close, new_close, factor, source
        )
        VALUES ('DXG', '2026-11-27', '2026-11-26', 23000, %s, 0.87, 'dnse_lightspeed')
        """,
        (new_close,),
    )
    alerts = postcheck_corporate_actions(db_conn, today=date(2026, 11, 28)).detail["alerts"]
    if should_alert:
        assert alerts == [
            {
                "symbol": "DXG",
                "ex_date": "2026-11-27",
                "reason": "ratio_mismatch",
                "expected": 20000,
                "actual": new_close,
            }
        ]
        assert type(alerts[0]["expected"]) is int
    else:
        assert alerts == []

from datetime import date

import psycopg
import pytest

from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.jobs.corporate_actions import (
    CorporateSource,
    Observation,
    reconcile_corporate_actions,
    upsert_observations,
)

EX_DATE = date(2026, 11, 27)


def _cash_obs(source: CorporateSource, cash: int, *, ex_date: date = EX_DATE) -> Observation:
    return Observation(
        source=source,
        symbol="FPT",
        kind="cash_dividend",
        ex_date=ex_date,
        record_date=date(2026, 11, 28),
        payment_date=date(2026, 12, 10),
        cash_per_share=cash,
        ratio_numerator=None,
        ratio_denominator=None,
        raw={"cash": cash},
    )


def _bonus_obs(source: CorporateSource, *, payment_date: date | None) -> Observation:
    return Observation(
        source=source,
        symbol="FPT",
        kind="bonus_shares",
        ex_date=EX_DATE,
        record_date=date(2026, 11, 28),
        payment_date=payment_date,
        cash_per_share=None,
        ratio_numerator=1,
        ratio_denominator=10,
        raw={"ratio": "1:10"},
    )


def _reconcile(conn: psycopg.Connection, rows: list[Observation]):  # type: ignore[no-untyped-def]
    upsert_observations(conn, rows)
    return reconcile_corporate_actions(conn, [(r.symbol, r.kind, r.ex_date) for r in rows])


def _action_row(conn: psycopg.Connection, kind_class: str = "cash") -> tuple[object, ...] | None:
    return conn.execute(
        "SELECT id, cash_per_share, status, source FROM corporate_actions "
        "WHERE symbol = 'FPT' AND kind_class = %s AND ex_date = %s",
        (kind_class, EX_DATE),
    ).fetchone()


def _alert_reasons(outcome) -> list[str]:  # type: ignore[no-untyped-def]
    return [alert["reason"] for alert in outcome.detail["alerts"]]


@pytest.fixture
def fpt(db_conn: psycopg.Connection) -> psycopg.Connection:
    upsert_instruments(db_conn, [InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)])
    return db_conn


@pytest.mark.db
def test_partially_applied_action_is_not_rewritten_by_sync(fpt: psycopg.Connection) -> None:
    """Apply crashed mid-loop: one account has a ca: journal but applied_at is still NULL."""
    _reconcile(fpt, [_cash_obs("dnse", 1000)])
    action = _action_row(fpt)
    assert action is not None
    system_account = fpt.execute(
        "SELECT id FROM paper_accounts WHERE kind = 'system' LIMIT 1"
    ).fetchone()
    assert system_account is not None
    fpt.execute(
        "INSERT INTO ledger_journals (account_id, kind, ref_type, ref_id, trading_date,"
        " occurred_at, idempotency_key)"
        " VALUES (%s, 'corporate_action', 'corporate_action', %s, %s, now(), %s)",
        (system_account[0], str(action[0]), EX_DATE, f"ca:{action[0]}:crash-test"),
    )

    outcome = _reconcile(fpt, [_cash_obs("dnse", 1200)])

    assert "changed_after_apply" in _alert_reasons(outcome)
    assert _action_row(fpt) == (action[0], 1000, "single_source", "dnse")


@pytest.mark.db
def test_unsupported_primary_source_in_corporate_rule_set_raises(
    fpt: psycopg.Connection,
) -> None:
    fpt.execute(
        "INSERT INTO market_rule_sets (scope, effective_from, params) VALUES ('CORPORATE', %s, %s)",
        (
            date(2026, 1, 1),
            '{"cashPaymentFallbackDays":15,"stockDividendLockDays":20,"primarySource":"other"}',
        ),
    )

    with pytest.raises(LookupError, match="CORPORATE"):
        _reconcile(fpt, [_cash_obs("dnse", 1000)])


@pytest.mark.db
def test_primary_source_before_any_corporate_rule_set_raises(fpt: psycopg.Connection) -> None:
    with pytest.raises(LookupError, match="CORPORATE"):
        _reconcile(fpt, [_cash_obs("dnse", 1000, ex_date=date(1999, 12, 31))])


@pytest.mark.db
def test_share_action_with_a_payment_date_does_not_re_alert_after_apply(
    fpt: psycopg.Connection,
) -> None:
    rows = [_bonus_obs("manual", payment_date=date(2026, 12, 10))]
    _reconcile(fpt, rows)
    fpt.execute("UPDATE corporate_actions SET applied_at = now() WHERE symbol = 'FPT'")

    outcome = _reconcile(fpt, rows)

    assert _alert_reasons(outcome) == []


@pytest.mark.db
def test_stock_dividend_and_bonus_shares_on_same_ex_date_collapse_to_one_row(
    fpt: psycopg.Connection,
) -> None:
    sd = Observation(
        source="dnse",
        symbol="FPT",
        kind="stock_dividend",
        ex_date=EX_DATE,
        record_date=date(2026, 11, 25),
        payment_date=None,
        cash_per_share=None,
        ratio_numerator=3,
        ratio_denominator=20,
        raw={"kind": "stock_dividend"},
    )
    bs = _bonus_obs("manual", payment_date=None)
    _reconcile(fpt, [sd, bs])
    rows = fpt.execute(
        "SELECT kind, kind_class, status FROM corporate_actions"
        " WHERE symbol = 'FPT' AND ex_date = %s",
        (EX_DATE,),
    ).fetchall()
    assert rows == [("bonus_shares", "shares", "manual")]


@pytest.mark.db
def test_a_leftover_vnstock_observation_does_not_turn_dnse_into_a_conflict(
    fpt: psycopg.Connection,
) -> None:
    """Spike rows with source='vnstock' may remain in a dev DB; reconcile reads dnse/manual only."""
    fpt.execute(
        """
        INSERT INTO corporate_action_observations (
            source, symbol, kind, ex_date, record_date, payment_date, cash_per_share, raw
        )
        VALUES ('vnstock', 'FPT', 'cash_dividend', %s, '2026-11-28', '2026-12-10', 1200, '{}')
        """,
        (EX_DATE,),
    )
    outcome = _reconcile(fpt, [_cash_obs("dnse", 1000)])
    assert _alert_reasons(outcome) == []
    row = _action_row(fpt)
    assert row is not None
    assert row[1:] == (1000, "single_source", "dnse")

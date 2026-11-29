from datetime import date
from decimal import Decimal

import pytest

from gemtrade_data.jobs.corporate_actions import (
    Observation,
    cash_from_par_percent,
    normalize_ratio,
    reconcile_key,
)


def _obs(
    source: str,
    *,
    kind: str = "cash_dividend",
    payment_date: date | None = date(2026, 12, 5),
    cash: int | None = 1000,
    num: int | None = None,
    den: int | None = None,
) -> Observation:
    return Observation(
        source=source,  # type: ignore[arg-type]
        symbol="FPT",
        kind=kind,
        ex_date=date(2026, 11, 24),
        record_date=date(2026, 11, 25),
        payment_date=payment_date,
        cash_per_share=cash,
        ratio_numerator=num,
        ratio_denominator=den,
        raw={"source": source},
    )


def test_normalize_ratio_and_cash_from_par_percent() -> None:
    assert normalize_ratio(15, 100) == (3, 20)
    assert cash_from_par_percent(Decimal("15")) == 1500
    assert cash_from_par_percent(Decimal("12.5")) == 1250
    with pytest.raises(ValueError):
        cash_from_par_percent(Decimal("12.345"))


@pytest.mark.parametrize(
    (
        "name",
        "observations",
        "primary",
        "exp_status",
        "exp_source",
        "exp_reason",
        "exp_pay",
        "exp_cash",
    ),
    [
        (
            "equal_primary_payment_wins",
            [
                _obs("dnse", payment_date=date(2026, 12, 5)),
                _obs("secondary", payment_date=date(2026, 12, 6)),
            ],
            "dnse",
            "confirmed",
            "dnse",
            None,
            date(2026, 12, 5),
            1000,
        ),
        (
            "equal_fills_missing_payment_date",
            [_obs("dnse", payment_date=None), _obs("secondary", payment_date=date(2026, 12, 6))],
            "dnse",
            "confirmed",
            "dnse",
            None,
            date(2026, 12, 6),
            1000,
        ),
        (
            "single_primary_no_alert",
            [_obs("dnse", payment_date=date(2026, 12, 5))],
            "dnse",
            "single_source",
            "dnse",
            None,
            date(2026, 12, 5),
            1000,
        ),
        (
            "single_non_primary_waits",
            [_obs("secondary", payment_date=date(2026, 12, 6))],
            "dnse",
            "single_source",
            "secondary",
            "waiting_non_primary",
            date(2026, 12, 6),
            1000,
        ),
        (
            "mismatch_is_conflict",
            [_obs("dnse", cash=1000), _obs("secondary", cash=1200)],
            "dnse",
            "conflict",
            "dnse",
            "conflict",
            date(2026, 12, 5),
            1000,
        ),
        (
            "normalized_share_ratios_confirm",
            [
                _obs("dnse", kind="stock_dividend", cash=None, num=15, den=100),
                _obs("secondary", kind="bonus_shares", cash=None, num=3, den=20),
            ],
            "dnse",
            "confirmed",
            "dnse",
            None,
            date(2026, 12, 5),
            None,
        ),
        (
            "manual_always_wins",
            [_obs("dnse", cash=1000), _obs("manual", cash=1500)],
            "dnse",
            "manual",
            "manual",
            None,
            date(2026, 12, 5),
            1500,
        ),
    ],
)
def test_reconcile_key_cases(
    name: str,
    observations: list[Observation],
    primary: str,
    exp_status: str,
    exp_source: str,
    exp_reason: str | None,
    exp_pay: date,
    exp_cash: int | None,
) -> None:
    del name
    dec = reconcile_key(observations, primary=primary)  # type: ignore[arg-type]
    assert dec.status == exp_status
    assert dec.source == exp_source
    assert dec.reason == exp_reason
    assert dec.values is not None
    assert dec.values.payment_date == exp_pay
    assert dec.values.cash_per_share == exp_cash

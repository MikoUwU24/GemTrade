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


def test_reconcile_key_cases() -> None:
    # dnse+vnstock equal -> confirmed (payment date from dnse)
    d1 = _obs("dnse", payment_date=date(2026, 12, 5))
    v1 = _obs("vnstock", payment_date=date(2026, 12, 6))
    dec = reconcile_key([d1, v1], primary="dnse")
    assert dec.status == "confirmed"
    assert dec.source == "dnse"
    assert dec.values is not None
    assert dec.values.payment_date == date(2026, 12, 5)

    # no dnse payment date -> the later one (vnstock's)
    d2 = _obs("dnse", payment_date=None)
    v2 = _obs("vnstock", payment_date=date(2026, 12, 6))
    dec2 = reconcile_key([d2, v2], primary="dnse")
    assert dec2.status == "confirmed"
    assert dec2.values is not None
    assert dec2.values.payment_date == date(2026, 12, 6)

    # only vnstock with primary vnstock -> single_source (no waiting alert)
    dec3 = reconcile_key([v1], primary="vnstock")
    assert dec3.status == "single_source"
    assert dec3.reason is None

    # only dnse with primary vnstock -> single_source + alert waiting_non_primary
    dec4 = reconcile_key([d1], primary="vnstock")
    assert dec4.status == "single_source"
    assert dec4.reason == "waiting_non_primary"

    # 1,000 vs 1,200 VND -> conflict
    dec5 = reconcile_key([_obs("dnse", cash=1000), _obs("vnstock", cash=1200)], primary="dnse")
    assert dec5.status == "conflict"

    # 15% of shares vs 15/100 -> equal after normalization (3/20)
    sd = _obs("dnse", kind="stock_dividend", cash=None, num=15, den=100)
    bs = _obs("vnstock", kind="bonus_shares", cash=None, num=3, den=20)
    dec6 = reconcile_key([sd, bs], primary="dnse")
    assert dec6.status == "confirmed"

    # any manual observation -> manual with the manual values
    m = _obs("manual", cash=1500)
    dec7 = reconcile_key([d1, m], primary="dnse")
    assert dec7.status == "manual"
    assert dec7.source == "manual"
    assert dec7.values is not None
    assert dec7.values.cash_per_share == 1500

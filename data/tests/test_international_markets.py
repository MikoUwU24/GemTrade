import json
from pathlib import Path

import pytest

from gemtrade_data.international.markets import (
    INTERNATIONAL_MARKETS,
    market_of_symbol,
    notional_minor_units,
    quote_units,
)
from gemtrade_data.international.symbols import from_yahoo_eu_jp, to_yahoo_eu_jp

NOTIONAL_FIXTURE = (
    Path(__file__).resolve().parents[2]
    / "packages/trading-core/fixtures/international/notional.json"
)


@pytest.mark.parametrize("case", json.loads(NOTIONAL_FIXTURE.read_text(encoding="utf-8")))
def test_notional_minor_units_matches_shared_fixture(case: dict[str, object]) -> None:
    """RFE10: the Python divisor and rounding give the same minor units as the TS function."""
    info = INTERNATIONAL_MARKETS[str(case["market"])]
    assert (
        notional_minor_units(
            int(str(case["quantity"])),
            int(str(case["price"])),
            info.price_divisor,
            "up" if case["rounding"] == "up" else "down",
        )
        == case["expected"]
    )


def test_market_table_matches_the_typescript_registry() -> None:
    expected = {
        "us": ("USD", "US", 2, 1),
        "xetra": ("EUR", "DE", 2, 1),
        "lse": ("GBP", "L", 2, 100),
        "paris": ("EUR", "PA", 2, 1),
        "tse": ("JPY", "T", 1, 10),
    }
    actual = {
        market: (info.currency, info.suffix, info.price_scale, info.price_divisor)
        for market, info in INTERNATIONAL_MARKETS.items()
    }
    assert actual == expected


@pytest.mark.parametrize(
    ("symbol", "market"),
    [
        ("SAP.DE", "xetra"),
        ("VOD.L", "lse"),
        ("BT-A.L", "lse"),
        ("MC.PA", "paris"),
        ("7203.T", "tse"),
        ("BRK.B.US", "us"),
        ("FPT", "vn"),
        ("ABC.XX", "vn"),
    ],
)
def test_market_of_symbol_uses_the_last_dot(symbol: str, market: str) -> None:
    assert market_of_symbol(symbol) == market


@pytest.mark.parametrize(
    ("internal", "yahoo", "market"),
    [
        ("SAP.DE", "SAP.DE", "xetra"),
        ("BT-A.L", "BT-A.L", "lse"),
        ("MC.PA", "MC.PA", "paris"),
        ("MT.PA", "MT.AS", "paris"),
        ("7203.T", "7203.T", "tse"),
        ("GDAXI.DE", "^GDAXI", "xetra"),
        ("FTSE.L", "^FTSE", "lse"),
        ("FCHI.PA", "^FCHI", "paris"),
        ("N225.T", "^N225", "tse"),
    ],
)
def test_eu_jp_yahoo_symbols_round_trip(internal: str, yahoo: str, market: str) -> None:
    assert to_yahoo_eu_jp(internal) == yahoo
    assert from_yahoo_eu_jp(yahoo, market) == internal


def test_eu_jp_mapping_rejects_other_markets() -> None:
    with pytest.raises(ValueError):
        to_yahoo_eu_jp("AAPL.US")
    with pytest.raises(ValueError):
        from_yahoo_eu_jp("SAP.DE", "lse")
    with pytest.raises(ValueError):
        from_yahoo_eu_jp("AAPL", "us")


def test_notional_rejects_zero_divisor() -> None:
    with pytest.raises(ValueError):
        notional_minor_units(1, 1, 0, "up")


QUOTE_UNITS_FIXTURE = NOTIONAL_FIXTURE.with_name("quote-units.json")


@pytest.mark.parametrize("case", json.loads(QUOTE_UNITS_FIXTURE.read_text(encoding="utf-8")))
def test_quote_units_match_the_shared_fixture(case: dict[str, object]) -> None:
    """BR-172: `CPG.L` is priced in USD cents, `VOD.L` in hundredths of a penny, as in TS."""
    units = quote_units(str(case["symbol"]))
    assert (units.currency, units.price_divisor) == (case["currency"], case["priceDivisor"])


def test_yahoo_names_pence_only_for_sterling_lse_lines() -> None:
    assert quote_units("VOD.L").yahoo_currency == "GBp"
    assert quote_units("CPG.L").yahoo_currency == "USD"

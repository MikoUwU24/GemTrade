"""RFS8: names and exchange tickers tag international news; common words and VN symbols do not."""

import pytest

from gemtrade_data.news.intl_tagging import alias_of, tag_international

KNOWN = frozenset(
    {"VOD.L", "SIE.DE", "ENR.DE", "AIR.DE", "AIR.PA", "7203.T", "BRK.B.US", "AAPL.US", "EOAN.DE"}
)
ALIASES = {
    "vodafone": frozenset({"VOD.L"}),
    "siemens": frozenset({"SIE.DE"}),
    "siemens energy": frozenset({"ENR.DE"}),
    "airbus": frozenset({"AIR.DE", "AIR.PA"}),
    "toyota motor": frozenset({"7203.T"}),
    "e.on": frozenset({"EOAN.DE"}),
}


@pytest.mark.parametrize(
    ("name", "alias"),
    [
        ("Vodafone Group Plc", "Vodafone"),
        ("Apple Inc.", "Apple"),
        ("Alphabet Inc. (Class A)", "Alphabet"),
        ("Walt Disney Company (The)", "Walt Disney"),
        ("KKR & Co.", "KKR"),
        ("Toyota Motor Co., Ltd.", "Toyota Motor"),
        ("TKO Group Holdings", "TKO"),
        ("Visa", "Visa"),
        ("Group", "Group"),
    ],
)
def test_alias_of_strips_legal_suffixes(name: str, alias: str) -> None:
    assert alias_of(name) == alias


@pytest.mark.parametrize(
    ("text", "symbols"),
    [
        ("VODAFONE raises its dividend", ["VOD.L"]),
        ("Vodafones rivals", []),
        ("Toyota Motor, Airbus win order", ["7203.T", "AIR.DE", "AIR.PA"]),
        ("Siemens Energy jumps", ["ENR.DE"]),
        ("Siemens Energy and Siemens jump", ["ENR.DE", "SIE.DE"]),
        ("E.ON cuts prices", ["EOAN.DE"]),
        ("Shares (LON: VOD) and (NYSE:BRK.B) fell.", ["BRK.B.US", "VOD.L"]),
        ("TYO: 7203.", ["7203.T"]),
        ("NASDAQ: ZZZZ", []),
        ("FPT and a shell company", []),
    ],
)
def test_tag_international(text: str, symbols: list[str]) -> None:
    assert tag_international(text, aliases=ALIASES, known=KNOWN) == symbols


def test_without_aliases_only_exchange_tickers_count() -> None:
    assert tag_international("Apple (NASDAQ: AAPL)", aliases={}, known=KNOWN) == ["AAPL.US"]

import pytest

from gemtrade_data.international.symbols import (
    from_alpaca,
    from_yahoo,
    is_us_symbol,
    to_alpaca,
    to_yahoo,
)


def test_is_us_symbol() -> None:
    assert is_us_symbol("AAPL.US") is True
    assert is_us_symbol("BRK.B.US") is True
    assert is_us_symbol("aapl.us") is True
    assert is_us_symbol("FPT") is False
    assert is_us_symbol("AAPL.DE") is False


def test_to_alpaca_strips_us_suffix_and_preserves_class_dot() -> None:
    assert to_alpaca("AAPL.US") == "AAPL"
    assert to_alpaca("BRK.B.US") == "BRK.B"
    assert to_alpaca("BF.B.US") == "BF.B"
    assert to_alpaca("brk.b.us") == "BRK.B"


def test_to_yahoo_maps_class_dot_to_dash_and_gspc_index() -> None:
    assert to_yahoo("AAPL.US") == "AAPL"
    assert to_yahoo("BRK.B.US") == "BRK-B"
    assert to_yahoo("BF.B.US") == "BF-B"
    assert to_yahoo("GSPC.US") == "^GSPC"


def test_from_alpaca_appends_us_suffix() -> None:
    assert from_alpaca("AAPL") == "AAPL.US"
    assert from_alpaca("BRK.B") == "BRK.B.US"
    assert from_alpaca("BF.B") == "BF.B.US"
    assert from_alpaca("brk.b") == "BRK.B.US"


def test_from_yahoo_maps_dash_to_dot_and_gspc_index() -> None:
    assert from_yahoo("AAPL") == "AAPL.US"
    assert from_yahoo("BRK-B") == "BRK.B.US"
    assert from_yahoo("BF-B") == "BF.B.US"
    assert from_yahoo("^GSPC") == "GSPC.US"


@pytest.mark.parametrize(
    "bad_symbol",
    ["", "   ", "FPT", "AAPL.DE", "7203.T", "VOD.L", ".US", "AAPL.", "BRK..B.US"],
)
def test_to_alpaca_and_to_yahoo_reject_unknown_or_invalid_symbols(bad_symbol: str) -> None:
    with pytest.raises(ValueError):
        to_alpaca(bad_symbol)
    with pytest.raises(ValueError):
        to_yahoo(bad_symbol)


@pytest.mark.parametrize("bad_market", ["vn", "de", "jp", ""])
def test_from_vendors_reject_unsupported_market(bad_market: str) -> None:
    with pytest.raises(ValueError):
        from_alpaca("AAPL", market=bad_market)
    with pytest.raises(ValueError):
        from_yahoo("AAPL", market=bad_market)


@pytest.mark.parametrize("bad_symbol", ["", "   ", ".B", "BRK.", "BRK..B", "AAPL.US"])
def test_from_alpaca_rejects_invalid_symbol(bad_symbol: str) -> None:
    with pytest.raises(ValueError):
        from_alpaca(bad_symbol)


@pytest.mark.parametrize(
    "bad_symbol",
    ["", "   ", "SAP.DE", "7203.T", "AAPL.US", "^DJI", "-B", "BRK-", "BRK--B"],
)
def test_from_yahoo_rejects_invalid_or_non_us_symbol(bad_symbol: str) -> None:
    with pytest.raises(ValueError):
        from_yahoo(bad_symbol)

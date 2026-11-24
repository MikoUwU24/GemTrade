import pytest

from gemtrade_data.realtime.price_band import price_band


def test_hose_stock_band_rounds_toward_reference() -> None:
    assert price_band(124100, "stock", "HOSE") == (132787, 115413)


@pytest.mark.parametrize(
    ("kind", "exchange", "expected"),
    [
        ("stock", "HNX", (110000, 90000)),
        ("etf", "UPCOM", (115000, 85000)),
        ("cw", "HOSE", (107000, 93000)),
        ("future", "HNX", (107000, 93000)),
    ],
)
def test_flat_bands_per_market(kind: str, exchange: str, expected: tuple[int, int]) -> None:
    assert price_band(100000, kind, exchange) == expected


def test_ceil_rounds_down_and_floor_rounds_up() -> None:
    # 101 * 1.07 = 108.07 -> 108; 101 * 0.93 = 93.93 -> 94
    assert price_band(101, "stock", "HOSE") == (108, 94)


def test_index_and_crypto_have_no_band() -> None:
    assert price_band(125000, "index", "INDEX") == (0, 0)
    assert price_band(125000, "crypto", "BINANCE") == (0, 0)


def test_missing_reference_gives_zero_band() -> None:
    assert price_band(0, "stock", "HOSE") == (0, 0)


def test_unknown_market_is_rejected() -> None:
    with pytest.raises(ValueError, match="no price band"):
        price_band(100, "stock", "NASDAQ")

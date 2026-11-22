from datetime import date

from gemtrade_data.adapters.prices import parse_vn_date, to_int_price


def test_to_int_price_stock_is_full_vnd() -> None:
    assert to_int_price("28600", "stock") == 28600
    assert to_int_price("28600.0", "etf") == 28600


def test_to_int_price_index_scale_and_rounding() -> None:
    assert to_int_price("510.56", "index") == 51056
    assert to_int_price("1250.455", "index") == 125046  # ROUND_HALF_UP, not banker's


def test_to_int_price_future_scale() -> None:
    assert to_int_price("1300.1", "future") == 13001


def test_to_int_price_accepts_numbers() -> None:
    assert to_int_price(28600, "stock") == 28600
    assert to_int_price(510.56, "index") == 51056


def test_parse_vn_date() -> None:
    assert parse_vn_date("05/03/2024") == date(2024, 3, 5)  # dd/mm, not mm/dd
    assert parse_vn_date("2024-03-05") == date(2024, 3, 5)

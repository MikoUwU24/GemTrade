import datetime

from gemtrade_data.domain import DailyBar
from gemtrade_data.quality import check_daily_bars, valid_bars


def bar(
    sym: str = "FPT",
    d: str = "2024-03-05",
    o: int = 100,
    h: int = 110,
    l: int = 95,  # noqa: E741
    c: int = 105,
    v: int = 1000,
) -> DailyBar:
    return DailyBar(sym, datetime.date.fromisoformat(d), o, h, l, c, v, "test")


def day(d: str) -> datetime.date:
    return datetime.date.fromisoformat(d)


def summarize(
    bars: list[DailyBar], days: set[datetime.date]
) -> list[tuple[str, str, datetime.date | None]]:
    return [(i.rule, i.severity, i.date) for i in check_daily_bars(bars, days)]


def test_clean_bars_have_no_issues() -> None:
    assert summarize([bar()], {day("2024-03-05")}) == []


def test_non_positive_price() -> None:
    assert summarize([bar(o=0, l=0)], set()) == [("non_positive_price", "error", day("2024-03-05"))]


def test_ohlc_order_low_above_body() -> None:
    assert summarize([bar(l=101)], set()) == [("ohlc_order", "error", day("2024-03-05"))]


def test_ohlc_order_high_below_body() -> None:
    assert summarize([bar(h=104)], set()) == [("ohlc_order", "error", day("2024-03-05"))]


def test_negative_volume() -> None:
    assert summarize([bar(v=-1)], set()) == [("negative_volume", "error", day("2024-03-05"))]


def test_duplicate_emits_one_issue_per_key() -> None:
    assert summarize([bar(), bar()], set()) == [("duplicate", "error", day("2024-03-05"))]


def test_non_trading_day() -> None:
    assert summarize([bar(d="2024-03-09")], {day("2024-03-05")}) == [
        ("non_trading_day", "warn", day("2024-03-09"))
    ]


def test_gap_detected_between_first_and_last_bar() -> None:
    days = {day("2024-03-04"), day("2024-03-05"), day("2024-03-06")}
    bars = [bar(d="2024-03-04"), bar(d="2024-03-06")]
    assert summarize(bars, days) == [("gap", "warn", day("2024-03-05"))]


def test_no_gap_before_first_bar() -> None:
    days = {day("2024-03-04"), day("2024-03-05"), day("2024-03-06")}
    assert summarize([bar(d="2024-03-05"), bar(d="2024-03-06")], days) == []


def test_empty_trading_days_skips_calendar_rules() -> None:
    bars = [bar(d="2024-03-04"), bar(d="2024-03-09")]
    assert summarize(bars, set()) == []


def test_issues_sorted_by_symbol_date_rule() -> None:
    bars = [bar(sym="VNM", v=-1), bar(sym="FPT", d="2024-03-06", v=-1), bar(sym="FPT", v=-1)]
    issues = check_daily_bars(bars, set())
    assert [(i.symbol, i.date) for i in issues] == [
        ("FPT", day("2024-03-05")),
        ("FPT", day("2024-03-06")),
        ("VNM", day("2024-03-05")),
    ]


def test_valid_bars_drops_errors_keeps_warnings() -> None:
    good = bar(d="2024-03-05")
    warned = bar(d="2024-03-09")
    bad = bar(d="2024-03-06", v=-1)
    bars = [good, warned, bad]
    issues = check_daily_bars(bars, {day("2024-03-05"), day("2024-03-06")})
    assert valid_bars(bars, issues) == [good, warned]


def test_valid_bars_drops_both_duplicates() -> None:
    other = bar(sym="VNM")
    bars = [bar(), bar(), other]
    assert valid_bars(bars, check_daily_bars(bars, set())) == [other]

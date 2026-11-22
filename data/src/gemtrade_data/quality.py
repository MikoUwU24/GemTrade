import datetime
from collections import Counter, defaultdict
from collections.abc import Sequence
from typing import Literal

from gemtrade_data.domain import DailyBar, QualityIssue

Severity = Literal["error", "warn"]


def _issue(bar: DailyBar, rule: str, severity: Severity, detail: str) -> QualityIssue:
    return QualityIssue(bar.symbol, bar.date, rule, severity, detail)


def _check_single_bar(bar: DailyBar) -> list[QualityIssue]:
    issues: list[QualityIssue] = []
    prices = (bar.open, bar.high, bar.low, bar.close)
    if any(price <= 0 for price in prices):
        issues.append(_issue(bar, "non_positive_price", "error", f"prices={prices}"))
    if bar.low > min(bar.open, bar.close) or bar.high < max(bar.open, bar.close):
        issues.append(_issue(bar, "ohlc_order", "error", f"prices={prices}"))
    if bar.volume < 0:
        issues.append(_issue(bar, "negative_volume", "error", f"volume={bar.volume}"))
    return issues


def _find_duplicates(bars: Sequence[DailyBar]) -> list[QualityIssue]:
    counts = Counter((bar.symbol, bar.date) for bar in bars)
    return [
        QualityIssue(symbol, date, "duplicate", "error", f"{count} bars for the same key")
        for (symbol, date), count in counts.items()
        if count > 1
    ]


def _find_non_trading_days(
    bars: Sequence[DailyBar], trading_days: set[datetime.date]
) -> list[QualityIssue]:
    return [
        _issue(bar, "non_trading_day", "warn", "date is not in the trading calendar")
        for bar in bars
        if bar.date not in trading_days
    ]


def _find_gaps(bars: Sequence[DailyBar], trading_days: set[datetime.date]) -> list[QualityIssue]:
    dates_by_symbol: dict[str, set[datetime.date]] = defaultdict(set)
    for bar in bars:
        dates_by_symbol[bar.symbol].add(bar.date)
    issues: list[QualityIssue] = []
    for symbol, dates in dates_by_symbol.items():
        first, last = min(dates), max(dates)
        missing = {day for day in trading_days if first <= day <= last} - dates
        issues.extend(
            QualityIssue(symbol, day, "gap", "warn", "trading day has no bar") for day in missing
        )
    return issues


def check_daily_bars(
    bars: Sequence[DailyBar], trading_days: set[datetime.date]
) -> list[QualityIssue]:
    """Return issues sorted by (symbol, date, rule). An empty calendar skips calendar rules."""
    issues = [issue for bar in bars for issue in _check_single_bar(bar)]
    issues.extend(_find_duplicates(bars))
    if trading_days:
        issues.extend(_find_non_trading_days(bars, trading_days))
        issues.extend(_find_gaps(bars, trading_days))
    return sorted(issues, key=lambda i: (i.symbol, i.date or datetime.date.min, i.rule))


def valid_bars(bars: Sequence[DailyBar], issues: Sequence[QualityIssue]) -> list[DailyBar]:
    """Drop every bar whose (symbol, date) carries an error issue; warnings are kept."""
    rejected = {(i.symbol, i.date) for i in issues if i.severity == "error"}
    return [bar for bar in bars if (bar.symbol, bar.date) not in rejected]

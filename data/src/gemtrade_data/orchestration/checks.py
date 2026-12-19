from datetime import UTC

from dagster import AssetCheckResult, AssetCheckSeverity, ResourceParam, asset_check

from gemtrade_data.jobs.calendar_markets import (
    US_CALENDAR_MIN_FUTURE_DAYS,
    last_future_trading_day,
    last_future_us_trading_day,
)
from gemtrade_data.jobs.entrypoints import check_ohlcv_quality, indicator_row_gap
from gemtrade_data.orchestration.assets import (
    EU_JP_CALENDAR_MARKETS,
    indicators_daily,
    ohlcv_1d,
    trading_calendar,
    trading_calendar_international,
    trading_calendar_us,
)
from gemtrade_data.orchestration.resources import EodServices

# Checks only report: a failing check turns red in the UI but never deletes or blocks data.
Gemtrade = ResourceParam[EodServices]


@asset_check(
    asset=ohlcv_1d, description="No bar breaks OHLC order, is non-positive or has volume < 0."
)
def ohlc_valid(gemtrade: Gemtrade) -> AssetCheckResult:
    with gemtrade.connect() as conn:
        counts = check_ohlcv_quality(conn)
    violations = counts.ohlc_order + counts.non_positive + counts.negative_volume
    return AssetCheckResult(
        passed=violations == 0,
        severity=AssetCheckSeverity.ERROR,
        metadata={
            "ohlc_order": counts.ohlc_order,
            "non_positive": counts.non_positive,
            "negative_volume": counts.negative_volume,
        },
    )


@asset_check(asset=trading_calendar, description="No ohlcv_1d bar falls on a non-trading day.")
def no_bars_on_non_trading_days(gemtrade: Gemtrade) -> AssetCheckResult:
    with gemtrade.connect() as conn:
        counts = check_ohlcv_quality(conn)
    return AssetCheckResult(
        passed=counts.bars_on_non_trading_days == 0,
        severity=AssetCheckSeverity.ERROR,
        metadata={"bars_on_non_trading_days": counts.bars_on_non_trading_days},
    )


@asset_check(asset=indicators_daily, description="Every ohlcv_1d bar has an indicators row.")
def rows_match_ohlcv(gemtrade: Gemtrade) -> AssetCheckResult:
    with gemtrade.connect() as conn:
        gap = indicator_row_gap(conn)
    return AssetCheckResult(
        passed=gap == 0, severity=AssetCheckSeverity.ERROR, metadata={"missing_rows": gap}
    )


@asset_check(
    asset=trading_calendar_us,
    description="Warn when the last future US trading day is less than 90 days away.",
)
def us_calendar_freshness(gemtrade: Gemtrade) -> AssetCheckResult:
    today = gemtrade.now().astimezone(UTC).date()
    with gemtrade.connect() as conn:
        last_trading_day = last_future_us_trading_day(conn)
    if last_trading_day is None:
        return AssetCheckResult(
            passed=False,
            severity=AssetCheckSeverity.WARN,
            metadata={"last_trading_day": "none", "days_remaining": -1},
        )
    days_remaining = (last_trading_day - today).days
    return AssetCheckResult(
        passed=days_remaining >= US_CALENDAR_MIN_FUTURE_DAYS,
        severity=AssetCheckSeverity.WARN,
        metadata={
            "last_trading_day": last_trading_day.isoformat(),
            "days_remaining": days_remaining,
            "min_future_days": US_CALENDAR_MIN_FUTURE_DAYS,
        },
    )


EOD_CHECKS = [ohlc_valid, no_bars_on_non_trading_days, rows_match_ohlcv]


@asset_check(
    asset=trading_calendar_international,
    description="Warn when any EU/JP market has fewer than 90 future trading days.",
)
def international_calendar_freshness(gemtrade: Gemtrade) -> AssetCheckResult:
    today = gemtrade.now().astimezone(UTC).date()
    days_remaining: dict[str, int] = {}
    with gemtrade.connect() as conn:
        for market in EU_JP_CALENDAR_MARKETS:
            last_day = last_future_trading_day(conn, market)
            days_remaining[market] = -1 if last_day is None else (last_day - today).days
    return AssetCheckResult(
        passed=all(days >= US_CALENDAR_MIN_FUTURE_DAYS for days in days_remaining.values()),
        severity=AssetCheckSeverity.WARN,
        metadata={
            **{f"days_remaining_{market}": days for market, days in days_remaining.items()},
            "min_future_days": US_CALENDAR_MIN_FUTURE_DAYS,
        },
    )


INTERNATIONAL_CHECKS = [us_calendar_freshness, international_calendar_freshness]

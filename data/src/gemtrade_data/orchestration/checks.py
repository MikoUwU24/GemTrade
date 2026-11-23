from dagster import AssetCheckResult, AssetCheckSeverity, ResourceParam, asset_check

from gemtrade_data.jobs.entrypoints import check_ohlcv_quality, indicator_row_gap
from gemtrade_data.orchestration.assets import indicators_daily, ohlcv_1d, trading_calendar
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


EOD_CHECKS = [ohlc_valid, no_bars_on_non_trading_days, rows_match_ohlcv]

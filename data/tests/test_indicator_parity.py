"""BR-24: the screener reads `indicators_daily` (built by `indicator_rows`) and the backtest
computes indicators in `_enrich_symbol_indicators`; on the same bars both must agree to 1e-6,
warm-up cells included. Charts, alerts and the golden fixtures are covered elsewhere."""

import datetime
import math

import polars as pl
import pytest

from gemtrade_data.backtest.signals import (
    _enrich_symbol_indicators,
    _indicator_col_name,
    required_warmup_bars,
)
from gemtrade_data.contracts._generated import Clause, IndicatorParams
from gemtrade_data.indicators.compute import OhlcvSeries
from gemtrade_data.jobs.indicators_daily import COLUMN_SPECS, ColumnSpec, indicator_rows

BAR_COUNT = 260
TOLERANCE = 1e-6
FIRST_INDICATOR_CELL = 2
SYMBOL = "PARITY"


def _bars() -> pl.DataFrame:
    start = datetime.date(2030, 1, 1)
    closes = [100.0 + 10.0 * math.sin(index / 7.0) + index * 0.05 for index in range(BAR_COUNT)]
    return pl.DataFrame(
        {
            "symbol": [SYMBOL] * BAR_COUNT,
            "date": [start + datetime.timedelta(days=index) for index in range(BAR_COUNT)],
            "close": closes,
            "high": [close + 1.5 for close in closes],
            "low": [close - 1.25 for close in closes],
            "volume": [1_000 + (index * 37) % 500 for index in range(BAR_COUNT)],
        }
    )


def _params(spec: ColumnSpec) -> IndicatorParams:
    as_ints = {key: int(value) for key, value in spec.params.items()}
    return IndicatorParams.model_validate({"id": spec.indicator_id, **as_ints})


@pytest.mark.parametrize(
    "position_and_spec", list(enumerate(COLUMN_SPECS)), ids=lambda p: p[1].column
)
def test_screener_and_backtest_compute_the_same_indicator(
    position_and_spec: tuple[int, ColumnSpec],
) -> None:
    position, spec = position_and_spec
    bars = _bars()
    series = OhlcvSeries(
        close=bars["close"].to_list(),
        high=bars["high"].to_list(),
        low=bars["low"].to_list(),
        volume=[float(volume) for volume in bars["volume"].to_list()],
    )
    screener = [
        row[FIRST_INDICATOR_CELL + position]
        for row in indicator_rows(SYMBOL, bars["date"].to_list(), series)
    ]

    params = _params(spec)
    enriched = _enrich_symbol_indicators(bars, {spec.column: params})
    backtest = enriched[_indicator_col_name(params, spec.output)].to_list()

    assert [value is None for value in screener] == [value is None for value in backtest]
    for screener_value, backtest_value in zip(screener, backtest, strict=True):
        if screener_value is not None and backtest_value is not None:
            assert screener_value == pytest.approx(backtest_value, rel=TOLERANCE, abs=TOLERANCE)


BACKTEST_START = 900
FULL_HISTORY_BARS = 1000


def _long_bars() -> pl.DataFrame:
    start = datetime.date(2029, 1, 1)
    closes = [
        100.0 + 25.0 * math.sin(index / 11.0) + 8.0 * math.cos(index / 3.0)
        for index in range(FULL_HISTORY_BARS)
    ]
    return pl.DataFrame(
        {
            "symbol": [SYMBOL] * FULL_HISTORY_BARS,
            "date": [start + datetime.timedelta(days=index) for index in range(FULL_HISTORY_BARS)],
            "close": closes,
            "high": [close + 2.0 for close in closes],
            "low": [close - 2.0 for close in closes],
            "volume": [1_000 + (index * 53) % 700 for index in range(FULL_HISTORY_BARS)],
        }
    )


@pytest.mark.parametrize("spec", COLUMN_SPECS, ids=lambda spec: spec.column)
def test_backtest_warmup_history_reproduces_full_history_values(spec: ColumnSpec) -> None:
    """The backtest loads only `required_warmup_bars` before its start date; smoothed indicators
    (EMA, RSI, ATR, MACD) must still match the full-history values the screener and chart use."""
    params = _params(spec)
    clause = Clause.model_validate(
        {
            "left": {"kind": "price"},
            "op": "crosses_above",
            "right": {
                "kind": "indicator",
                "params": params.model_dump(mode="json"),
                "output": spec.output,
            },
        }
    )
    warmup = required_warmup_bars([clause])
    assert warmup <= BACKTEST_START
    bars = _long_bars()
    column = _indicator_col_name(params, spec.output)

    full = _enrich_symbol_indicators(bars, {spec.column: params})[column].to_list()
    window = bars.slice(BACKTEST_START - warmup)
    truncated = _enrich_symbol_indicators(window, {spec.column: params})[column].to_list()

    for full_value, truncated_value in zip(full[BACKTEST_START:], truncated[warmup:], strict=True):
        assert truncated_value is not None
        assert truncated_value == pytest.approx(full_value, rel=TOLERANCE, abs=TOLERANCE)

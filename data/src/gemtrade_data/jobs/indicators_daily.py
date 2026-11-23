import datetime
from collections.abc import Sequence
from dataclasses import dataclass
from typing import NamedTuple

import psycopg

from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.db.repo import list_instruments, load_daily_series, upsert_indicators_daily
from gemtrade_data.indicators.compute import OhlcvSeries, compute_indicator, warmup_bars


class ColumnSpec(NamedTuple):
    column: str
    indicator_id: str
    params: dict[str, float]
    output: str


# Default parameters from business-spec section 5; column order matches INDICATOR_COLUMNS
# in the repo layer.
COLUMN_SPECS: tuple[ColumnSpec, ...] = (
    ColumnSpec("sma20", "sma", {"n": 20}, "value"),
    ColumnSpec("sma50", "sma", {"n": 50}, "value"),
    ColumnSpec("sma200", "sma", {"n": 200}, "value"),
    ColumnSpec("ema12", "ema", {"n": 12}, "value"),
    ColumnSpec("ema26", "ema", {"n": 26}, "value"),
    ColumnSpec("rsi14", "rsi", {"n": 14}, "value"),
    ColumnSpec("macd", "macd", {"fast": 12, "slow": 26, "signal": 9}, "macd"),
    ColumnSpec("macd_signal", "macd", {"fast": 12, "slow": 26, "signal": 9}, "signal"),
    ColumnSpec("macd_hist", "macd", {"fast": 12, "slow": 26, "signal": 9}, "hist"),
    ColumnSpec("bb_upper", "bollinger", {"n": 20, "k": 2}, "upper"),
    ColumnSpec("bb_middle", "bollinger", {"n": 20, "k": 2}, "middle"),
    ColumnSpec("bb_lower", "bollinger", {"n": 20, "k": 2}, "lower"),
    ColumnSpec("stoch_k", "stochastic", {"k": 14, "smooth": 3, "d": 3}, "k"),
    ColumnSpec("stoch_d", "stochastic", {"k": 14, "smooth": 3, "d": 3}, "d"),
    ColumnSpec("atr14", "atr", {"n": 14}, "value"),
    ColumnSpec("volume_ma20", "volumeMa", {"n": 20}, "value"),
)

IndicatorRow = tuple[str, datetime.date, *tuple[float | None, ...]]


@dataclass(frozen=True, slots=True)
class IndicatorsReport:
    symbols_done: int
    rows_written: int


def _masked_column(spec: ColumnSpec, series: OhlcvSeries) -> list[float | None]:
    values = compute_indicator(spec.indicator_id, spec.params, series)[spec.output]
    first_valid = warmup_bars(spec.indicator_id, spec.params) - 1
    return [None if index < first_valid else value for index, value in enumerate(values)]


def indicator_rows(
    symbol: str, dates: Sequence[datetime.date], series: OhlcvSeries
) -> list[IndicatorRow]:
    """One row per date; cells inside an indicator's warm-up window (BR-25) are None."""
    columns = [_masked_column(spec, series) for spec in COLUMN_SPECS]
    return [
        (symbol, day, *(column[index] for column in columns)) for index, day in enumerate(dates)
    ]


def compute_indicators_daily(
    conn: psycopg.Connection, symbols: Sequence[str] | None
) -> IndicatorsReport:
    targets = list(symbols) if symbols is not None else [i.symbol for i in list_instruments(conn)]
    symbols_done = 0
    rows_written = 0
    for symbol in targets:
        _, series, dates = load_daily_series(conn, symbol)
        if not dates:
            continue
        rows_written += upsert_indicators_daily(conn, indicator_rows(symbol, dates, series))
        # Per-symbol commit keeps memory flat and preserves finished symbols if a later one fails.
        conn.commit()
        symbols_done += 1
    return IndicatorsReport(symbols_done, rows_written)


def to_outcome(report: IndicatorsReport) -> JobOutcome:
    return JobOutcome(
        rows=report.rows_written,
        status="success",
        detail={"symbols_done": report.symbols_done},
    )

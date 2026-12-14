"""Batch indicator computation built on the incremental streams."""

import math
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from gemtrade_data.indicators.streams import (
    Atr,
    Bollinger,
    Ema,
    Macd,
    Rsi,
    Sma,
    Stochastic,
    VolumeMa,
)

Column = list[float | None]
Outputs = dict[str, Column]
SMOOTHED_WARMUP_FACTOR = 3
STOCHASTIC_WARMUP_OFFSET = 2
# Weight left on a smoothed indicator's seed after `history_bars`; at 1e-8 a run that starts
# late reproduces the full-history value to the 1e-6 of BR-24.
SEED_WEIGHT_LIMIT = 1e-8


@dataclass(frozen=True, slots=True)
class OhlcvSeries:
    close: list[float]
    high: list[float]
    low: list[float]
    volume: list[float]


def _period(params: Mapping[str, float], key: str) -> int:
    value = params[key]
    if isinstance(value, bool) or int(value) != value:
        raise ValueError(
            f"{key} period must be an integer >= 1, got {value!r}; pass a positive integer"
        )
    return int(value)


def _scalar(stream: Sma | Ema | Rsi | VolumeMa, values: list[float]) -> Outputs:
    return {"value": [stream.next(x) for x in values]}


def _atr(params: Mapping[str, float], series: OhlcvSeries) -> Outputs:
    stream = Atr(_period(params, "n"))
    values = [
        stream.next(h, lo, c)
        for h, lo, c in zip(series.high, series.low, series.close, strict=True)
    ]
    return {"value": values}


def _macd(params: Mapping[str, float], series: OhlcvSeries) -> Outputs:
    stream = Macd(_period(params, "fast"), _period(params, "slow"), _period(params, "signal"))
    points = [stream.next(x) for x in series.close]
    return {
        "macd": [p.macd if p else None for p in points],
        "signal": [p.signal if p else None for p in points],
        "hist": [p.hist if p else None for p in points],
    }


def _bollinger(params: Mapping[str, float], series: OhlcvSeries) -> Outputs:
    stream = Bollinger(_period(params, "n"), float(params["k"]))
    points = [stream.next(x) for x in series.close]
    return {
        "upper": [p.upper if p else None for p in points],
        "middle": [p.middle if p else None for p in points],
        "lower": [p.lower if p else None for p in points],
    }


def _stochastic(params: Mapping[str, float], series: OhlcvSeries) -> Outputs:
    stream = Stochastic(_period(params, "k"), _period(params, "smooth"), _period(params, "d"))
    points = [
        stream.next(h, lo, c)
        for h, lo, c in zip(series.high, series.low, series.close, strict=True)
    ]
    return {
        "k": [p.k if p else None for p in points],
        "d": [p.d if p else None for p in points],
    }


_COMPUTERS: dict[str, Callable[[Mapping[str, float], OhlcvSeries], Outputs]] = {
    "sma": lambda p, s: _scalar(Sma(_period(p, "n")), s.close),
    "ema": lambda p, s: _scalar(Ema(_period(p, "n")), s.close),
    "rsi": lambda p, s: _scalar(Rsi(_period(p, "n")), s.close),
    "volumeMa": lambda p, s: _scalar(VolumeMa(_period(p, "n")), s.volume),
    "atr": _atr,
    "macd": _macd,
    "bollinger": _bollinger,
    "stochastic": _stochastic,
}


def compute_indicator(
    indicator_id: str, params: Mapping[str, float], series: OhlcvSeries
) -> Outputs:
    computer = _COMPUTERS.get(indicator_id)
    if computer is None:
        raise ValueError(
            f"Unknown indicator id {indicator_id!r}; expected one of {sorted(_COMPUTERS)}"
        )
    return computer(params, series)


def warmup_bars(indicator_id: str, params: Mapping[str, float]) -> int:
    match indicator_id:
        case "sma" | "volumeMa" | "bollinger":
            return _period(params, "n")
        case "ema" | "rsi" | "atr":
            return SMOOTHED_WARMUP_FACTOR * _period(params, "n")
        case "macd":
            return SMOOTHED_WARMUP_FACTOR * _period(params, "slow") + _period(params, "signal")
        case "stochastic":
            return (
                _period(params, "k")
                + _period(params, "smooth")
                + _period(params, "d")
                - STOCHASTIC_WARMUP_OFFSET
            )
    raise ValueError(f"Unknown indicator id {indicator_id!r}; expected one of {sorted(_COMPUTERS)}")


def _decay_bars(alpha: float) -> int:
    """Bars after which a smoother with factor `alpha` keeps < SEED_WEIGHT_LIMIT of its seed."""
    return math.ceil(math.log(SEED_WEIGHT_LIMIT) / math.log(1.0 - alpha))


def history_bars(indicator_id: str, params: Mapping[str, float]) -> int:
    """History a late-starting run needs to match a full-history run (BR-24): the warm-up plus,
    for EMA, Wilder RSI/ATR and MACD, the bars their seed takes to fade below SEED_WEIGHT_LIMIT."""
    warmup = warmup_bars(indicator_id, params)
    match indicator_id:
        case "ema":
            return warmup + _decay_bars(2.0 / (_period(params, "n") + 1))
        case "rsi" | "atr":
            return warmup + _decay_bars(1.0 / _period(params, "n"))
        case "macd":
            slow = _decay_bars(2.0 / (_period(params, "slow") + 1))
            signal = _decay_bars(2.0 / (_period(params, "signal") + 1))
            return warmup + slow + signal
    return warmup

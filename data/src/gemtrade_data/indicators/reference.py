"""Definitional reference implementations of the catalog indicators.

Every output index is recomputed from scratch (no carried state) so the code reads like
the definition table in the P1a plan. Clarity beats speed here: this module generates the
golden vectors that the production TypeScript and Python implementations are tested against.
Period arguments are not range-checked against the catalog (tiny test cases use periods below
catalog minimums); they only have to be >= 1.
"""

import math
from collections.abc import Mapping, Sequence

Series = list[float | None]

PERCENT_SCALE = 100.0
NEUTRAL_PERCENT = 50.0
WARMUP_SMOOTHING_FACTOR = 3


def _require_period(name: str, period: int) -> None:
    if period < 1:
        raise ValueError(f"{name} period must be >= 1, got {period}; pass a positive integer")


def _mean(values: Sequence[float]) -> float:
    return math.fsum(values) / len(values)


def _sma_at(values: Sequence[float], n: int, i: int) -> float:
    return _mean(values[i - n + 1 : i + 1])


def _ema_at(values: Sequence[float], n: int, i: int) -> float:
    """EMA at index i of a fully-defined series; seed is the SMA of the first n values."""
    alpha = 2 / (n + 1)
    ema = _mean(values[:n])
    for j in range(n, i + 1):
        ema = alpha * values[j] + (1 - alpha) * ema
    return ema


def ref_sma(values: Sequence[float], n: int) -> Series:
    _require_period("SMA", n)
    return [_sma_at(values, n, i) if i >= n - 1 else None for i in range(len(values))]


def ref_ema(values: Sequence[float], n: int) -> Series:
    _require_period("EMA", n)
    return [_ema_at(values, n, i) if i >= n - 1 else None for i in range(len(values))]


def _wilder_average_at(terms: Sequence[float], n: int, i: int) -> float:
    """Wilder average at index i; `terms[0]` is the first term of the seed window of size n."""
    average = _mean(terms[:n])
    for j in range(n, i + 1):
        average = (average * (n - 1) + terms[j]) / n
    return average


def _rsi_from_averages(avg_gain: float, avg_loss: float) -> float:
    if avg_loss == 0:
        return PERCENT_SCALE if avg_gain > 0 else NEUTRAL_PERCENT
    return PERCENT_SCALE - PERCENT_SCALE / (1 + avg_gain / avg_loss)


def ref_rsi(closes: Sequence[float], n: int) -> Series:
    _require_period("RSI", n)
    # Index shift: gains[j] belongs to close index j + 1, so RSI at i uses gains[:i].
    gains = [max(closes[i] - closes[i - 1], 0.0) for i in range(1, len(closes))]
    losses = [max(closes[i - 1] - closes[i], 0.0) for i in range(1, len(closes))]
    result: Series = []
    for i in range(len(closes)):
        if i < n:
            result.append(None)
            continue
        avg_gain = _wilder_average_at(gains[:i], n, i - 1)
        avg_loss = _wilder_average_at(losses[:i], n, i - 1)
        result.append(_rsi_from_averages(avg_gain, avg_loss))
    return result


def ref_macd(closes: Sequence[float], fast: int, slow: int, signal: int) -> dict[str, Series]:
    _require_period("MACD fast", fast)
    _require_period("MACD slow", slow)
    _require_period("MACD signal", signal)
    size = len(closes)
    macd_start = slow - 1
    macd_line: list[float] = [
        _ema_at(closes, fast, i) - _ema_at(closes, slow, i) for i in range(macd_start, size)
    ]
    macd: Series = [None] * min(macd_start, size) + list(macd_line)
    signal_line: Series = [None] * size
    hist: Series = [None] * size
    for i in range(macd_start + signal - 1, size):
        offset = i - macd_start
        signal_value = _ema_at(macd_line, signal, offset)
        signal_line[i] = signal_value
        hist[i] = macd_line[offset] - signal_value
    return {"macd": macd, "signal": signal_line, "hist": hist}


def ref_bollinger(closes: Sequence[float], n: int, k: float) -> dict[str, Series]:
    _require_period("Bollinger", n)
    upper: Series = []
    middle: Series = []
    lower: Series = []
    for i in range(len(closes)):
        if i < n - 1:
            upper.append(None)
            middle.append(None)
            lower.append(None)
            continue
        window = closes[i - n + 1 : i + 1]
        mean = _mean(window)
        deviation = math.sqrt(_mean([(value - mean) ** 2 for value in window]))
        upper.append(mean + k * deviation)
        middle.append(mean)
        lower.append(mean - k * deviation)
    return {"upper": upper, "middle": middle, "lower": lower}


def _raw_k_at(
    high: Sequence[float], low: Sequence[float], close: Sequence[float], k: int, i: int
) -> float:
    highest = max(high[i - k + 1 : i + 1])
    lowest = min(low[i - k + 1 : i + 1])
    if highest == lowest:
        return NEUTRAL_PERCENT
    return PERCENT_SCALE * (close[i] - lowest) / (highest - lowest)


def ref_stochastic(
    high: Sequence[float], low: Sequence[float], close: Sequence[float], k: int, smooth: int, d: int
) -> dict[str, Series]:
    _require_period("Stochastic %K", k)
    _require_period("Stochastic smooth", smooth)
    _require_period("Stochastic %D", d)
    size = len(close)
    raw_k = {i: _raw_k_at(high, low, close, k, i) for i in range(k - 1, size)}
    first_k = k + smooth - 2
    percent_k: Series = [None] * size
    for i in range(first_k, size):
        percent_k[i] = _mean([raw_k[j] for j in range(i - smooth + 1, i + 1)])
    first_d = k + smooth + d - 3
    percent_d: Series = [None] * size
    for i in range(first_d, size):
        window = [percent_k[j] for j in range(i - d + 1, i + 1)]
        percent_d[i] = _mean([value for value in window if value is not None])
    return {"k": percent_k, "d": percent_d}


def _true_range_at(
    high: Sequence[float], low: Sequence[float], close: Sequence[float], i: int
) -> float:
    if i == 0:
        return high[0] - low[0]
    return max(high[i] - low[i], abs(high[i] - close[i - 1]), abs(low[i] - close[i - 1]))


def ref_atr(high: Sequence[float], low: Sequence[float], close: Sequence[float], n: int) -> Series:
    _require_period("ATR", n)
    true_ranges = [_true_range_at(high, low, close, i) for i in range(len(close))]
    return [
        _wilder_average_at(true_ranges, n, i) if i >= n - 1 else None for i in range(len(close))
    ]


def ref_volume_ma(volumes: Sequence[float], n: int) -> Series:
    return ref_sma(volumes, n)


def ref_warmup_bars(indicator_id: str, params: Mapping[str, float]) -> int:
    match indicator_id:
        case "sma" | "volumeMa" | "bollinger":
            return int(params["n"])
        case "ema" | "rsi" | "atr":
            return WARMUP_SMOOTHING_FACTOR * int(params["n"])
        case "macd":
            return WARMUP_SMOOTHING_FACTOR * int(params["slow"]) + int(params["signal"])
        case "stochastic":
            return int(params["k"]) + int(params["smooth"]) + int(params["d"]) - 2
    raise ValueError(f"Unknown indicator id {indicator_id!r}; expected one of the catalog ids")

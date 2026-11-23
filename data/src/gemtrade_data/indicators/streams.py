"""Incremental indicator streams; each `next` call consumes one candle.

Streams return None until the value is mathematically defined. Masking the warm-up region
(BR-25) is the caller's job. Same algorithm as the TypeScript package so both match the
shared golden vectors (BR-24).
"""

import math
from collections import deque
from dataclasses import dataclass

PERCENT_MAX = 100.0
PERCENT_NEUTRAL = 50.0
EMA_SMOOTHING_NUMERATOR = 2


@dataclass(frozen=True, slots=True)
class MacdPoint:
    macd: float
    signal: float | None
    hist: float | None


@dataclass(frozen=True, slots=True)
class BandPoint:
    upper: float
    middle: float
    lower: float


@dataclass(frozen=True, slots=True)
class StochPoint:
    k: float
    d: float | None


def require_period(name: str, value: int) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(
            f"{name} period must be an integer >= 1, got {value!r}; pass a positive integer"
        )


class Sma:
    def __init__(self, n: int) -> None:
        require_period("SMA", n)
        self._n = n
        self._window: deque[float] = deque(maxlen=n)
        self._sum = 0.0

    def next(self, x: float) -> float | None:
        if len(self._window) == self._n:
            self._sum -= self._window[0]
        self._window.append(x)
        self._sum += x
        return self._sum / self._n if len(self._window) == self._n else None


class VolumeMa(Sma):
    """SMA over volume; a separate name keeps call sites and the catalog id aligned."""


class Ema:
    def __init__(self, n: int) -> None:
        require_period("EMA", n)
        self._seed = Sma(n)
        self._alpha = EMA_SMOOTHING_NUMERATOR / (n + 1)
        self._ema: float | None = None

    def next(self, x: float) -> float | None:
        seeded = self._seed.next(x)
        if self._ema is None:
            self._ema = seeded
        else:
            self._ema = self._alpha * x + (1 - self._alpha) * self._ema
        return self._ema


def _rsi_from_averages(avg_gain: float, avg_loss: float) -> float:
    if avg_loss == 0:
        return PERCENT_MAX if avg_gain > 0 else PERCENT_NEUTRAL
    return PERCENT_MAX - PERCENT_MAX / (1 + avg_gain / avg_loss)


class Rsi:
    def __init__(self, n: int) -> None:
        require_period("RSI", n)
        self._n = n
        self._index = -1
        self._previous = 0.0
        self._avg_gain = 0.0
        self._avg_loss = 0.0

    def next(self, x: float) -> float | None:
        self._index += 1
        previous = self._previous
        self._previous = x
        if self._index == 0:
            return None
        gain = max(x - previous, 0.0)
        loss = max(previous - x, 0.0)
        n = self._n
        if self._index <= n:
            self._avg_gain += gain / n
            self._avg_loss += loss / n
            return _rsi_from_averages(self._avg_gain, self._avg_loss) if self._index == n else None
        self._avg_gain = (self._avg_gain * (n - 1) + gain) / n
        self._avg_loss = (self._avg_loss * (n - 1) + loss) / n
        return _rsi_from_averages(self._avg_gain, self._avg_loss)


class Macd:
    def __init__(self, fast: int, slow: int, signal: int) -> None:
        self._fast = Ema(fast)
        self._slow = Ema(slow)
        self._signal = Ema(signal)

    def next(self, x: float) -> MacdPoint | None:
        fast_value = self._fast.next(x)
        slow_value = self._slow.next(x)
        if fast_value is None or slow_value is None:
            return None
        macd = fast_value - slow_value
        signal_value = self._signal.next(macd)
        hist = None if signal_value is None else macd - signal_value
        return MacdPoint(macd=macd, signal=signal_value, hist=hist)


class Bollinger:
    def __init__(self, n: int, k: float) -> None:
        require_period("Bollinger", n)
        self._n = n
        self._k = k
        self._window: deque[float] = deque(maxlen=n)

    def next(self, x: float) -> BandPoint | None:
        self._window.append(x)
        if len(self._window) < self._n:
            return None
        # Variance is recomputed per window: a running sum of squares drifts on large prices.
        middle = sum(self._window) / self._n
        variance = sum((v - middle) ** 2 for v in self._window) / self._n
        band = self._k * math.sqrt(variance)
        return BandPoint(upper=middle + band, middle=middle, lower=middle - band)


class Stochastic:
    def __init__(self, k: int, smooth: int, d: int) -> None:
        require_period("Stochastic k", k)
        self._smooth_k = Sma(smooth)
        self._signal_d = Sma(d)
        self._highs: deque[float] = deque(maxlen=k)
        self._lows: deque[float] = deque(maxlen=k)
        self._k = k

    def next(self, h: float, l: float, c: float) -> StochPoint | None:  # noqa: E741 - h/l/c mirror the brief
        self._highs.append(h)
        self._lows.append(l)
        if len(self._highs) < self._k:
            return None
        highest = max(self._highs)
        lowest = min(self._lows)
        raw_k = (
            PERCENT_NEUTRAL
            if highest == lowest
            else PERCENT_MAX * (c - lowest) / (highest - lowest)
        )
        percent_k = self._smooth_k.next(raw_k)
        if percent_k is None:
            return None
        return StochPoint(k=percent_k, d=self._signal_d.next(percent_k))


class Atr:
    def __init__(self, n: int) -> None:
        require_period("ATR", n)
        self._n = n
        self._index = -1
        self._previous_close = 0.0
        self._atr = 0.0

    def next(self, h: float, l: float, c: float) -> float | None:  # noqa: E741 - h/l/c mirror the brief
        self._index += 1
        if self._index == 0:
            true_range = h - l
        else:
            true_range = max(h - l, abs(h - self._previous_close), abs(l - self._previous_close))
        self._previous_close = c
        n = self._n
        if self._index < n:
            self._atr += true_range / n
            return self._atr if self._index == n - 1 else None
        self._atr = (self._atr * (n - 1) + true_range) / n
        return self._atr

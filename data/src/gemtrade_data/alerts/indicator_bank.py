"""Stateful per-symbol bank of incremental indicator streams for alert evaluation."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass

from gemtrade_data.alerts.model import BarInput
from gemtrade_data.contracts._generated import (
    AtrParams,
    BollingerParams,
    EmaParams,
    IndicatorParams,
    MacdParams,
    RsiParams,
    SmaParams,
    StochasticParams,
    VolumeMaParams,
)
from gemtrade_data.indicators.compute import warmup_bars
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

OutputMap = dict[str, float | None]
StepFn = Callable[[BarInput], OutputMap]

_SCALAR_OUTPUTS: tuple[str, ...] = ("value",)
_MACD_OUTPUTS: tuple[str, ...] = ("macd", "signal", "hist")
_BOLLINGER_OUTPUTS: tuple[str, ...] = ("upper", "middle", "lower")
_STOCHASTIC_OUTPUTS: tuple[str, ...] = ("k", "d")


def indicator_key(params: IndicatorParams) -> str:
    """Return the canonical JSON key for a set of indicator parameters."""
    return json.dumps(params.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))


def _empty_outputs(outputs: tuple[str, ...]) -> OutputMap:
    return dict.fromkeys(outputs, None)


def _build_stream(params: IndicatorParams) -> tuple[StepFn, tuple[str, ...], int]:
    spec = params.root
    match spec:
        case SmaParams(n=n):
            sma = Sma(n)
            return (
                lambda bar: {"value": sma.next(bar.close)},
                _SCALAR_OUTPUTS,
                warmup_bars("sma", {"n": n}),
            )
        case EmaParams(n=n):
            ema = Ema(n)
            return (
                lambda bar: {"value": ema.next(bar.close)},
                _SCALAR_OUTPUTS,
                warmup_bars("ema", {"n": n}),
            )
        case RsiParams(n=n):
            rsi = Rsi(n)
            return (
                lambda bar: {"value": rsi.next(bar.close)},
                _SCALAR_OUTPUTS,
                warmup_bars("rsi", {"n": n}),
            )
        case VolumeMaParams(n=n):
            vma = VolumeMa(n)
            return (
                lambda bar: {"value": vma.next(bar.volume)},
                _SCALAR_OUTPUTS,
                warmup_bars("volumeMa", {"n": n}),
            )
        case AtrParams(n=n):
            atr = Atr(n)
            return (
                lambda bar: {"value": atr.next(bar.high, bar.low, bar.close)},
                _SCALAR_OUTPUTS,
                warmup_bars("atr", {"n": n}),
            )
        case MacdParams(fast=fast, slow=slow, signal=signal):
            if fast >= slow:
                raise ValueError(
                    f"MACD fast period ({fast}) must be shorter than slow period ({slow})"
                )
            macd = Macd(fast, slow, signal)

            def _step_macd(bar: BarInput) -> OutputMap:
                pt = macd.next(bar.close)
                if pt is None:
                    return _empty_outputs(_MACD_OUTPUTS)
                return {"macd": pt.macd, "signal": pt.signal, "hist": pt.hist}

            return (
                _step_macd,
                _MACD_OUTPUTS,
                warmup_bars("macd", {"fast": fast, "slow": slow, "signal": signal}),
            )
        case BollingerParams(n=n, k=k):
            bb = Bollinger(n, k)

            def _step_bb(bar: BarInput) -> OutputMap:
                pt = bb.next(bar.close)
                if pt is None:
                    return _empty_outputs(_BOLLINGER_OUTPUTS)
                return {"upper": pt.upper, "middle": pt.middle, "lower": pt.lower}

            return (
                _step_bb,
                _BOLLINGER_OUTPUTS,
                warmup_bars("bollinger", {"n": n, "k": k}),
            )
        case StochasticParams(k=k, smooth=smooth, d=d):
            stoch = Stochastic(k, smooth, d)

            def _step_stoch(bar: BarInput) -> OutputMap:
                pt = stoch.next(bar.high, bar.low, bar.close)
                if pt is None:
                    return _empty_outputs(_STOCHASTIC_OUTPUTS)
                return {"k": pt.k, "d": pt.d}

            return (
                _step_stoch,
                _STOCHASTIC_OUTPUTS,
                warmup_bars("stochastic", {"k": k, "smooth": smooth, "d": d}),
            )


@dataclass(slots=True)
class _StreamEntry:
    step: StepFn
    outputs: tuple[str, ...]
    warmup: int
    count: int
    previous: OutputMap
    current: OutputMap

    def resolve_output(self, output: str | None) -> str:
        if output is None:
            if len(self.outputs) == 1:
                return self.outputs[0]
            raise ValueError(
                f"Multi-output indicator requires explicit output; expected one of {self.outputs}"
            )
        if output not in self.outputs:
            raise ValueError(f"Unknown indicator output {output!r}; expected one of {self.outputs}")
        return output


class IndicatorBank:
    """Holds one streaming indicator instance per unique parameter set.

    Scaled-int prices are fed directly into `streams.py` so price-like outputs
    (SMA, EMA, Bollinger) remain in scaled-int units. Outputs are masked to None
    until the BR-25 warm-up bar count is reached.
    """

    def __init__(self) -> None:
        self._entries: dict[str, _StreamEntry] = {}

    def register(self, params: IndicatorParams) -> str:
        """Register an indicator stream idempotently and return its canonical key."""
        key = indicator_key(params)
        if key in self._entries:
            return key
        step, outputs, warmup = _build_stream(params)
        self._entries[key] = _StreamEntry(
            step=step,
            outputs=outputs,
            warmup=warmup,
            count=0,
            previous=_empty_outputs(outputs),
            current=_empty_outputs(outputs),
        )
        return key

    def push(self, bar: BarInput) -> None:
        """Advance every registered indicator stream by one bar."""
        for entry in self._entries.values():
            raw = entry.step(bar)
            entry.count += 1
            entry.previous = entry.current
            if entry.count < entry.warmup:
                entry.current = _empty_outputs(entry.outputs)
            else:
                entry.current = raw

    def value(self, key: str, output: str | None = None) -> float | None:
        """Return the current (post-warmup) output value for a registered stream."""
        entry = self._entries[key]
        return entry.current[entry.resolve_output(output)]

    def previous(self, key: str, output: str | None = None) -> float | None:
        """Return the previous bar's (post-warmup) output value for a registered stream."""
        entry = self._entries[key]
        return entry.previous[entry.resolve_output(output)]

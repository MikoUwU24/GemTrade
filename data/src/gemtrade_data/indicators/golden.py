"""Generate golden vectors for the indicator catalog.

    python -m gemtrade_data.indicators.golden --out <dir>

The output is deterministic (no network, DB or clock). Input series are rounded to
INPUT_DECIMALS before expected values are computed, so the expected values correspond exactly
to the inputs written to disk. Both the TypeScript and Python production implementations are
tested against these files (BR-24).
"""

import argparse
import json
import math
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from gemtrade_data.contracts import load_indicator_catalog
from gemtrade_data.indicators.reference import (
    Series,
    ref_atr,
    ref_bollinger,
    ref_ema,
    ref_macd,
    ref_rsi,
    ref_sma,
    ref_stochastic,
    ref_volume_ma,
    ref_warmup_bars,
)

INPUT_DECIMALS = 4
LCG_MULTIPLIER = 1103515245
LCG_INCREMENT = 12345
LCG_MODULUS = 2**31
LCG_SEED = 20261123

FLAT_CANDLES = 60
SHORT_CANDLES = 3
SYNTHETIC_CANDLES = 400
LONG_CANDLES = 3700

Params = dict[str, float]
Candles = dict[str, list[float]]

ALTERNATE_PARAMS: dict[str, Params] = {
    "sma": {"n": 5},
    "ema": {"n": 5},
    "rsi": {"n": 7},
    "macd": {"fast": 5, "slow": 13, "signal": 4},
    "bollinger": {"n": 10, "k": 1.5},
    "stochastic": {"k": 5, "smooth": 3, "d": 3},
    "atr": {"n": 7},
    "volumeMa": {"n": 5},
}

TINY_PARAMS: dict[str, Params] = {
    "sma": {"n": 3},
    "ema": {"n": 3},
    "rsi": {"n": 2},
    "macd": {"fast": 2, "slow": 3, "signal": 2},
    "bollinger": {"n": 3, "k": 2},
    "stochastic": {"k": 2, "smooth": 1, "d": 2},
    "atr": {"n": 2},
    "volumeMa": {"n": 2},
}

INPUT_FIELDS: dict[str, tuple[str, ...]] = {
    "sma": ("close",),
    "ema": ("close",),
    "rsi": ("close",),
    "macd": ("close",),
    "bollinger": ("close",),
    "stochastic": ("high", "low", "close"),
    "atr": ("high", "low", "close"),
    "volumeMa": ("volume",),
}


def _compute(indicator_id: str, candles: Candles, params: Params) -> dict[str, Series]:
    close = candles.get("close", [])
    calculators: dict[str, Callable[[], dict[str, Series]]] = {
        "sma": lambda: {"value": ref_sma(close, int(params["n"]))},
        "ema": lambda: {"value": ref_ema(close, int(params["n"]))},
        "rsi": lambda: {"value": ref_rsi(close, int(params["n"]))},
        "macd": lambda: ref_macd(
            close, int(params["fast"]), int(params["slow"]), int(params["signal"])
        ),
        "bollinger": lambda: ref_bollinger(close, int(params["n"]), params["k"]),
        "stochastic": lambda: ref_stochastic(
            candles.get("high", []),
            candles.get("low", []),
            close,
            int(params["k"]),
            int(params["smooth"]),
            int(params["d"]),
        ),
        "atr": lambda: {
            "value": ref_atr(
                candles.get("high", []), candles.get("low", []), close, int(params["n"])
            )
        },
        "volumeMa": lambda: {"value": ref_volume_ma(candles.get("volume", []), int(params["n"]))},
    }
    return calculators[indicator_id]()


def _round_input(values: Sequence[float]) -> list[float]:
    return [round(value, INPUT_DECIMALS) for value in values]


def _lcg_stream(seed: int) -> Callable[[], int]:
    state = seed

    def next_value() -> int:
        nonlocal state
        current = state
        state = (LCG_MULTIPLIER * state + LCG_INCREMENT) % LCG_MODULUS
        return current

    return next_value


def _unit(value: int) -> float:
    return value / LCG_MODULUS - 0.5


def _synthetic_candles(
    count: int,
    centre: float,
    swing: float,
    noise: float,
    period: float,
    wick: float,
    volume_base: float,
    volume_span: int,
) -> Candles:
    """Candles driven by one LCG stream: three draws per candle (x, u, v).

    `x` shapes close and volume, `u` and `v` size the upper and lower wick.
    """
    draw = _lcg_stream(LCG_SEED)
    close: list[float] = []
    high: list[float] = []
    low: list[float] = []
    volume: list[float] = []
    for t in range(count):
        x, u, v = draw(), draw(), draw()
        price = centre + swing * math.sin(t / period) + _unit(x) * noise
        close.append(price)
        high.append(price + abs(_unit(u)) * 2 * wick)
        low.append(price - abs(_unit(v)) * 2 * wick)
        volume.append(volume_base + x % volume_span)
    return {
        "close": _round_input(close),
        "high": _round_input(high),
        "low": _round_input(low),
        "volume": _round_input(volume),
    }


def _flat_candles() -> Candles:
    return {
        "close": [10.0] * FLAT_CANDLES,
        "high": [10.0] * FLAT_CANDLES,
        "low": [10.0] * FLAT_CANDLES,
        "volume": [1000.0] * FLAT_CANDLES,
    }


def _short_candles() -> Candles:
    return {
        "close": [10.0, 10.5, 10.25],
        "high": [10.5, 11.0, 10.75],
        "low": [9.5, 10.0, 10.0],
        "volume": [1000.0, 1500.0, 1200.0],
    }


def _tiny_candles(indicator_id: str) -> Candles:
    series = {
        "sma": {"close": [1.0, 2.0, 3.0, 4.0, 5.0]},
        "ema": {"close": [1.0, 2.0, 3.0, 4.0, 5.0]},
        "rsi": {"close": [1.0, 2.0, 3.0, 2.0]},
        "macd": {"close": [1.0, 2.0, 3.0, 4.0, 5.0]},
        "bollinger": {"close": [1.0, 2.0, 3.0]},
        "stochastic": {"high": [2.0, 3.0, 4.0], "low": [1.0, 2.0, 2.0], "close": [1.5, 2.5, 3.0]},
        "atr": {"high": [2.0, 3.0, 4.0], "low": [1.0, 2.0, 2.0], "close": [1.5, 2.5, 3.0]},
        "volumeMa": {"volume": [10.0, 20.0, 30.0]},
    }
    return series[indicator_id]


def _build_case(name: str, indicator_id: str, candles: Candles, params: Params) -> dict[str, Any]:
    needed = {field: candles[field] for field in INPUT_FIELDS[indicator_id]}
    return {
        "name": name,
        "params": params,
        "input": needed,
        "expected": _compute(indicator_id, needed, params),
        "warmupBars": ref_warmup_bars(indicator_id, params),
    }


def _param_sets(indicator_id: str, defaults: Sequence[Params]) -> list[Params]:
    return [*defaults, ALTERNATE_PARAMS[indicator_id]]


def _case_name(dataset: str, params: Mapping[str, float]) -> str:
    return dataset + "-" + "-".join(f"{value:g}" for value in params.values())


def build_indicator_document(indicator_id: str, defaults: Sequence[Params]) -> dict[str, Any]:
    datasets: dict[str, Candles] = {
        "flat": _flat_candles(),
        "short": _short_candles(),
        "synthetic-400": _synthetic_candles(
            SYNTHETIC_CANDLES,
            centre=50,
            swing=10,
            noise=4,
            period=15,
            wick=1.5,
            volume_base=1e5,
            volume_span=50000,
        ),
        "long-vnd": _synthetic_candles(
            LONG_CANDLES,
            centre=100000,
            swing=20000,
            noise=1000,
            period=40,
            wick=500,
            volume_base=1e7,
            volume_span=5_000_000,
        ),
    }
    cases = [
        _build_case(
            "tiny-hand", indicator_id, _tiny_candles(indicator_id), TINY_PARAMS[indicator_id]
        )
    ]
    for dataset, candles in datasets.items():
        for params in _param_sets(indicator_id, defaults):
            cases.append(_build_case(_case_name(dataset, params), indicator_id, candles, params))
    return {"indicator": indicator_id, "cases": cases}


def _dump_compact(value: object) -> str:
    return json.dumps(value, separators=(",", ":"), allow_nan=False)


def render_document(document: Mapping[str, Any]) -> str:
    """One case per line keeps diffs reviewable; floats use repr via the json module."""
    dump = _dump_compact
    case_lines = ",\n".join("    " + dump(case) for case in document["cases"])
    return (
        f'{{\n  "indicator": {dump(document["indicator"])},\n  "cases": [\n{case_lines}\n  ]\n}}\n'
    )


def write_all(out_dir: Path) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for spec in load_indicator_catalog():
        defaults = [
            {key: value for key, value in params.model_dump().items() if key != "id"}
            for params in spec.defaults
        ]
        document = build_indicator_document(spec.id, defaults)
        path = out_dir / f"{spec.id}.json"
        path.write_text(render_document(document), encoding="utf-8")
        written.append(path)
    return written


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="directory for <id>.json files")
    args = parser.parse_args()
    for path in write_all(args.out):
        print(path)


if __name__ == "__main__":
    main()

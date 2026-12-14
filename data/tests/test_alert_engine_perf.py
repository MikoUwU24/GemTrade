"""Performance benchmark for AlertEngine inside Processor (Review Focus 6)."""

from __future__ import annotations

import datetime
import math
import os
import statistics
import time
from collections.abc import Mapping, Sequence
from typing import Any

import pytest

from gemtrade_data.alerts.engine import AlertEngine
from gemtrade_data.alerts.model import BarInput
from gemtrade_data.alerts.store import AlertRow, Firing, FiringOutcome
from gemtrade_data.contracts._generated import Condition
from gemtrade_data.marketdata.clock import ReplayClock
from gemtrade_data.realtime.bars_repo import Bar1mRow
from gemtrade_data.realtime.processor import Processor, ProcessorDeps, ProcessorOptions
from gemtrade_data.realtime.quote_book import PriceLimits
from gemtrade_data.realtime.reference_prices import InstrumentMeta

pytestmark = pytest.mark.slow

NUM_SYMBOLS = 50
NUM_TICK_PRICE_ALERTS = 500
NUM_BAR_ALERTS = 500
NUM_TICKS = 5_000
BATCH_SIZE = 50
MAX_P95_OVERHEAD_RATIO = 0.20
MEASURE_ROUNDS = 10
MS = 1_000

T0 = int(datetime.datetime(2030, 6, 10, 2, 30, tzinfo=datetime.UTC).timestamp() * 1000)
EXPIRES_AT = datetime.datetime(2030, 12, 31, 17, 0, tzinfo=datetime.UTC)


class _NoopPubSub:
    def subscribe(self, *_channels: str) -> None:
        return None

    def get_message(self, timeout: float = 0.0) -> None:
        return None

    def close(self) -> None:
        return None


class _NoopPipeline:
    def hset(self, *_args: Any, **_kwargs: Any) -> _NoopPipeline:
        return self

    def publish(self, *_args: Any, **_kwargs: Any) -> _NoopPipeline:
        return self

    def xadd(self, *_args: Any, **_kwargs: Any) -> _NoopPipeline:
        return self

    def xack(self, *_args: Any, **_kwargs: Any) -> _NoopPipeline:
        return self

    def delete(self, *_args: Any, **_kwargs: Any) -> _NoopPipeline:
        return self

    def eval(self, *_args: Any, **_kwargs: Any) -> _NoopPipeline:
        return self

    def execute(self) -> list[Any]:
        return []


class _FakeValkey:
    """In-memory Valkey double serving pre-built md:ticks batches without TCP jitter."""

    def __init__(self, entries: list[tuple[str, dict[str, str]]]) -> None:
        self._entries = entries
        self._offset = 0

    def pubsub(self) -> _NoopPubSub:
        return _NoopPubSub()

    def pipeline(self, transaction: bool = True) -> _NoopPipeline:
        return _NoopPipeline()

    def xgroup_create(self, *_args: Any, **_kwargs: Any) -> None:
        return None

    def xreadgroup(
        self,
        groupname: str,
        consumername: str,
        streams: dict[str, str],
        count: int = 500,
        block: int | None = None,
    ) -> list[tuple[str, list[tuple[str, dict[str, str]]]]]:
        if streams.get("md:ticks") == "0":
            return []
        if self._offset >= len(self._entries):
            return []
        chunk = self._entries[self._offset : self._offset + count]
        self._offset += len(chunk)
        return [("md:ticks", chunk)]

    def scan_iter(self, match: str | None = None) -> list[str]:
        return []

    def hgetall(self, _key: str) -> dict[str, str]:
        return {}

    def hdel(self, *_args: Any) -> int:
        return 0


class _FakeProcessorStore:
    def __init__(self, symbols: Sequence[str]) -> None:
        self._instruments = {sym: InstrumentMeta(sym, "HOSE", sym, "stock", 0) for sym in symbols}
        self._limits = {sym: PriceLimits(ref=50_000, ceil=53_500, floor=46_500) for sym in symbols}

    def load_instruments(self) -> Mapping[str, InstrumentMeta]:
        return self._instruments

    def load_price_limits(
        self, trading_date: datetime.date, instruments: Mapping[str, InstrumentMeta]
    ) -> Mapping[str, PriceLimits]:
        return self._limits

    def upsert_bars(self, rows: Sequence[Bar1mRow]) -> None:
        return None


class _FakeAlertStore:
    def __init__(self, alerts: list[AlertRow], symbols: Sequence[str]) -> None:
        self._alerts = {a.id: a for a in alerts}
        self._bars = {
            sym: [
                BarInput(T0 - (25 - i) * 60_000, 50_000, 50_100, 49_900, 50_000, 1000)
                for i in range(25)
            ]
            for sym in symbols
        }

    def load_active(self, timeframe: str) -> list[AlertRow]:
        return [
            a for a in self._alerts.values() if a.status == "active" and a.timeframe == timeframe
        ]

    def load_one(self, alert_id: str) -> AlertRow | None:
        return self._alerts.get(alert_id)

    def load_recent_bars_1m(
        self, symbols: Sequence[str], limit: int = 600
    ) -> dict[str, list[BarInput]]:
        return {sym: list(self._bars.get(sym, []))[-limit:] for sym in symbols}

    def record_firing(
        self, firing: Firing, *, now: datetime.datetime, fires_once: bool
    ) -> FiringOutcome:
        return FiringOutcome("recorded", "notif-perf")


def _build_symbols() -> list[str]:
    return [f"SYM{i:02d}" for i in range(NUM_SYMBOLS)]


def _build_alerts(symbols: Sequence[str]) -> list[AlertRow]:
    alerts: list[AlertRow] = []
    # 500 tick-price alerts (10 per symbol: 5 >= above range, 5 <= below range)
    for i in range(NUM_TICK_PRICE_ALERTS):
        sym = symbols[i % len(symbols)]
        level = i // len(symbols)
        if level % 2 == 0:
            op = ">="
            threshold = 51_500 + level * 200
        else:
            op = "<="
            threshold = 48_500 - level * 200
        alerts.append(
            AlertRow(
                id=f"tp-{i}",
                user_id="user-perf",
                symbol=sym,
                timeframe="1m",
                condition=Condition.model_validate(
                    {
                        "all": [
                            {
                                "left": {"kind": "price"},
                                "op": op,
                                "right": {"kind": "const", "value": threshold},
                            }
                        ]
                    }
                ),
                mode="every_bar",
                cooldown_sec=300,
                tick_price=True,
                status="active",
                note=None,
                expires_at=EXPIRES_AT,
                last_fired_at=None,
                last_fired_bar_ts=None,
            )
        )
    # 500 bar-close alerts (10 per symbol, sharing SMA(20) / EMA(12) streams)
    for i in range(NUM_BAR_ALERTS):
        sym = symbols[i % len(symbols)]
        ind_params: dict[str, object] = (
            {"id": "sma", "n": 20} if i % 2 == 0 else {"id": "ema", "n": 12}
        )
        alerts.append(
            AlertRow(
                id=f"bar-{i}",
                user_id="user-perf",
                symbol=sym,
                timeframe="1m",
                condition=Condition.model_validate(
                    {
                        "all": [
                            {
                                "left": {"kind": "price"},
                                "op": ">",
                                "right": {"kind": "indicator", "params": ind_params},
                            }
                        ]
                    }
                ),
                mode="every_bar",
                cooldown_sec=300,
                tick_price=False,
                status="active",
                note=None,
                expires_at=EXPIRES_AT,
                last_fired_at=None,
                last_fired_bar_ts=None,
            )
        )
    return alerts


def _build_ticks(symbols: Sequence[str]) -> list[tuple[str, dict[str, str]]]:
    entries: list[tuple[str, dict[str, str]]] = []
    for i in range(NUM_TICKS):
        sym = symbols[i % len(symbols)]
        ts = T0 + i * 25  # spans 125 seconds (~2 closed bars per symbol)
        px = 50_000 + ((i % 21) - 10) * 100  # oscillates 49_000..51_000
        entries.append(
            (
                f"{ts}-{i}",
                {
                    "v": "1",
                    "src": "replay",
                    "sym": sym,
                    "ts": str(ts),
                    "px": str(px),
                    "vol": "100",
                    "side": "B",
                },
            )
        )
    return entries


def _p95(samples: list[float]) -> float:
    ordered = sorted(samples)
    idx = math.ceil(0.95 * len(ordered)) - 1
    return ordered[max(0, min(idx, len(ordered) - 1))]


def _measure_batch_durations(
    symbols: Sequence[str],
    entries: list[tuple[str, dict[str, str]]],
    alerts: list[AlertRow] | None,
) -> list[float]:
    clock = ReplayClock()
    valkey = _FakeValkey(entries)
    store = _FakeProcessorStore(symbols)
    engine: AlertEngine | None = None
    if alerts is not None:
        engine = AlertEngine(_FakeAlertStore(alerts, symbols), clock)
    deps = ProcessorDeps(
        valkey=valkey,  # type: ignore[arg-type]
        store=store,
        clock=clock,
        monotonic=time.monotonic,
        alerts=engine,
    )
    processor = Processor(
        deps, ProcessorOptions(consumer="perf", batch_size=BATCH_SIZE, block_ms=None)
    )
    processor.start()

    durations: list[float] = []
    # Warm up first batch (day seed) outside measurement
    processor.step()
    while True:
        t0 = time.perf_counter()
        count = processor.step()
        elapsed = time.perf_counter() - t0
        if count == 0:
            break
        durations.append(elapsed)
    processor.close()
    assert len(durations) >= (NUM_TICKS // BATCH_SIZE) - 2
    return durations


def _fastest_per_batch(runs: list[list[float]]) -> list[float]:
    """Each batch's fastest run.

    Every run replays the same batches, so scheduler and GC pauses only ever add time to a
    sample. Without the per-batch minimum, p95 of ~99 batches is the 5th slowest sample, which
    a busy runner decides: the old median-of-runs p95 swung from -30% to +62% on 2 CPUs.
    """
    return [min(samples) for samples in zip(*runs, strict=True)]


def _describe(label: str, durations: list[float]) -> str:
    """Separates a uniform slowdown (median) from a few expensive batches (slowest)."""
    slowest = sorted(((seconds, i) for i, seconds in enumerate(durations)), reverse=True)[:8]
    return (
        f"{label}: median={statistics.median(durations) * MS:.3f}ms "
        f"p95={_p95(durations) * MS:.3f}ms slowest="
        + " ".join(f"#{i}:{seconds * MS:.2f}" for seconds, i in slowest)
    )


def test_alerts_add_at_most_20_percent_to_batch_processing_p95() -> None:
    """Review Focus 6: 1,000 active alerts (500 tick-price on 50 symbols) over 5,000 ticks
    must add at most 20% to batch processing p95."""
    symbols = _build_symbols()
    entries = _build_ticks(symbols)
    alerts = _build_alerts(symbols)

    # Warm up interpreter / caches before the interleaved rounds.
    _measure_batch_durations(symbols, entries, alerts=None)
    _measure_batch_durations(symbols, entries, alerts=alerts)

    base_runs: list[list[float]] = []
    alert_runs: list[list[float]] = []
    for _ in range(MEASURE_ROUNDS):
        base_runs.append(_measure_batch_durations(symbols, entries, alerts=None))
        alert_runs.append(_measure_batch_durations(symbols, entries, alerts=alerts))

    baseline = _fastest_per_batch(base_runs)
    with_alerts = _fastest_per_batch(alert_runs)
    baseline_p95 = _p95(baseline)
    alerts_p95 = _p95(with_alerts)
    # os.getloadavg does not exist on Windows; the load figure is diagnostic only.
    load = f"{os.getloadavg()[0]:.1f}" if hasattr(os, "getloadavg") else "n/a"
    print(f"\ncpus={os.cpu_count()} load={load}")
    print(_describe("baseline", baseline))
    print(_describe("with_alerts", with_alerts))
    overhead = (alerts_p95 - baseline_p95) / baseline_p95
    print(
        f"\nAlertEngine perf p95: baseline={baseline_p95 * 1000:.3f}ms, "
        f"with_alerts={alerts_p95 * 1000:.3f}ms, overhead={overhead:.1%}"
    )

    assert overhead <= MAX_P95_OVERHEAD_RATIO, (
        f"AlertEngine p95 overhead {overhead:.1%} exceeded 20% "
        f"(baseline={baseline_p95 * 1000:.3f}ms, with_alerts={alerts_p95 * 1000:.3f}ms)"
    )

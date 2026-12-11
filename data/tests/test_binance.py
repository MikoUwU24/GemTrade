import asyncio
import contextlib
import itertools
import json
import random
from pathlib import Path

import pytest

from gemtrade_data.contracts._generated import Tick
from gemtrade_data.marketdata.backoff import backoff_delays
from gemtrade_data.marketdata.binance import (
    binance_trade_to_tick,
    run_trade_stream,
    unwrap_message,
)
from gemtrade_data.marketdata.parquet_ticks import read_ticks_parquet, write_ticks_parquet
from gemtrade_data.marketdata.scaling import to_scaled

FIXTURE = Path(__file__).parent / "fixtures" / "binance_trades.jsonl"


def _messages() -> list[dict[str, object]]:
    return [json.loads(line) for line in FIXTURE.read_text(encoding="utf-8").splitlines() if line]


def test_fixture_messages_map_to_valid_ticks() -> None:
    messages = _messages()
    assert len(messages) >= 20
    for message in messages:
        tick = Tick.model_validate(binance_trade_to_tick(unwrap_message(message)).model_dump())
        assert tick.sym.startswith("BINANCE:")
        assert tick.src == "binance"


def test_scaling_side_and_seq() -> None:
    raw = {"s": "BTCUSDT", "t": 42, "p": "98765.43210000", "q": "0.00100000", "T": 1700000000123}
    sell = binance_trade_to_tick({**raw, "m": True})
    assert sell.px == 9876543210000
    assert sell.vol == 100000
    assert sell.side == "S"
    assert sell.seq == 42
    assert sell.ts == 1700000000123
    assert sell.sym == "BINANCE:BTCUSDT"
    assert binance_trade_to_tick({**raw, "m": False}).side == "B"


def test_unwrap_handles_wrapped_and_raw() -> None:
    inner = {"s": "BTCUSDT"}
    assert unwrap_message({"stream": "x", "data": inner}) == inner
    assert unwrap_message(inner) == inner


def test_backoff_sequence_within_jitter() -> None:
    delays = list(itertools.islice(backoff_delays(rng=random.Random(7)), 10))
    for delay, base in zip(delays, [1, 2, 4, 8, 16, 30, 30, 30, 30, 30], strict=True):
        assert base * 0.7 <= delay <= base * 1.3


def test_parquet_roundtrip(tmp_path: Path) -> None:
    ticks = [
        Tick(
            v=1,
            src="binance",
            sym="BINANCE:BTCUSDT",
            ts=1000 + i,
            px=10**13,
            vol=5,
            side="B",
            seq=i if i != 1 else None,
        )
        for i in range(3)
    ]
    path = tmp_path / "nested" / "t.parquet"
    write_ticks_parquet(path, ticks)
    assert read_ticks_parquet(path) == ticks


class _Socket:
    def __init__(self, frames: list[str], error: Exception | None) -> None:
        self._frames = frames
        self._error = error

    async def __aenter__(self) -> "_Socket":
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None

    def __aiter__(self) -> "_Socket":
        return self

    async def __anext__(self) -> str:
        if self._frames:
            return self._frames.pop(0)
        if self._error:
            raise self._error
        raise asyncio.CancelledError


def test_stream_reconnects_after_drop_without_raising() -> None:
    frame = FIXTURE.read_text(encoding="utf-8").splitlines()[0]
    sockets = [
        _Socket([frame], ConnectionResetError("boom")),
        _Socket([frame], None),
    ]
    sleeps: list[float] = []
    ticks: list[Tick] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    def connect(url: str) -> _Socket:
        assert "btcusdt@trade" in url
        return sockets.pop(0)

    async def run() -> None:
        await run_trade_stream(
            ["BTCUSDT"], ticks.append, connect=connect, sleep=fake_sleep, rng=random.Random(1)
        )

    with contextlib.suppress(asyncio.CancelledError):
        asyncio.run(run())
    assert len(ticks) == 2
    assert len(sleeps) == 1
    assert 0.7 <= sleeps[0] <= 1.3


def test_malformed_frame_is_skipped() -> None:
    frame = FIXTURE.read_text(encoding="utf-8").splitlines()[0]
    sockets = [_Socket(["{not json", '{"s": "BTCUSDT"}', frame], None)]
    ticks: list[Tick] = []

    async def fake_sleep(delay: float) -> None:
        raise asyncio.CancelledError

    async def run() -> None:
        await run_trade_stream(
            ["BTCUSDT"], ticks.append, connect=lambda _: sockets.pop(0), sleep=fake_sleep
        )

    with contextlib.suppress(asyncio.CancelledError):
        asyncio.run(run())
    assert len(ticks) == 1


@pytest.mark.parametrize("payload", ["[1, 2]", '"x"', "123", "null"])
def test_non_object_json_frame_is_skipped(payload: str) -> None:
    frame = FIXTURE.read_text(encoding="utf-8").splitlines()[0]
    sockets = [_Socket([payload, frame], None)]
    ticks: list[Tick] = []

    async def fake_sleep(delay: float) -> None:
        raise asyncio.CancelledError

    async def run() -> None:
        await run_trade_stream(
            ["BTCUSDT"], ticks.append, connect=lambda _: sockets.pop(0), sleep=fake_sleep
        )

    with contextlib.suppress(asyncio.CancelledError):
        asyncio.run(run())
    assert len(ticks) == 1


def test_on_tick_oserror_propagates_without_reconnect() -> None:
    frame = FIXTURE.read_text(encoding="utf-8").splitlines()[0]
    sockets = [_Socket([frame], None)]

    def failing(_: Tick) -> None:
        raise OSError("disk full")

    async def run() -> None:
        await run_trade_stream(["BTCUSDT"], failing, connect=lambda _: sockets.pop(0))

    with pytest.raises(OSError, match="disk full"):
        asyncio.run(run())


@pytest.mark.parametrize("bad", ["1.234567891", "NaN", "Infinity", "-Infinity"])
def test_to_scaled_rejects_inexact(bad: str) -> None:
    with pytest.raises(ValueError, match="scale"):
        to_scaled(bad, 8)


def test_to_scaled_exact() -> None:
    assert to_scaled("98765.43210000", 8) == 9876543210000

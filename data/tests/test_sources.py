import asyncio
from pathlib import Path

import pytest

from gemtrade_data.contracts._generated import Phase, SessionEvent, Side, Tick
from gemtrade_data.marketdata.parquet_ticks import write_ticks_parquet
from gemtrade_data.realtime.sources import DISCONNECTED, BinanceSource, ReplaySource, SourceItem

FRAME = (
    '{"stream":"btcusdt@trade","data":{"e":"trade","T":1700000000000,"s":"BTCUSDT",'
    '"t":1,"p":"100.5","q":"0.25","m":false}}'
)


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
        await asyncio.sleep(3600)
        raise AssertionError("unreachable")


async def _take(source: BinanceSource | ReplaySource, count: int) -> list[SourceItem]:
    items: list[SourceItem] = []
    stream = source.stream()
    try:
        async for item in stream:
            items.append(item)
            if len(items) == count:
                break
    finally:
        await stream.aclose()  # type: ignore[attr-defined]
    return items


def test_binance_source_yields_ticks_and_reports_disconnect() -> None:
    sockets = [_Socket([FRAME], ConnectionResetError("boom")), _Socket([FRAME], None)]
    source = BinanceSource(["BTCUSDT"], connect=lambda _: sockets.pop(0))
    items = asyncio.run(asyncio.wait_for(_take(source, 3), timeout=5))
    kinds = [item if item is DISCONNECTED else type(item).__name__ for item in items]
    assert kinds == ["Tick", DISCONNECTED, "Tick"]
    assert isinstance(items[0], Tick)
    assert items[0].sym == "BINANCE:BTCUSDT"


def test_replay_source_yields_session_events_around_ticks(tmp_path: Path) -> None:
    ticks = [
        Tick(v=1, src="x", sym="HOSE:VNM", ts=1_000 + i * 10, px=100, vol=1, side=Side.B)
        for i in range(3)
    ]
    path = tmp_path / "ticks.parquet"
    write_ticks_parquet(path, ticks)
    items = asyncio.run(_take(ReplaySource(path, speed=60), 5))
    assert isinstance(items[0], SessionEvent) and items[0].phase == Phase.CONT
    assert items[1:4] == ticks
    assert isinstance(items[4], SessionEvent) and items[4].phase == Phase.CLOSED


def test_cli_ingest_requires_replay_file(capsys: pytest.CaptureFixture[str]) -> None:
    from gemtrade_data.cli import main

    assert main(["ingest", "--primary", "replay"]) == 1
    assert "--replay-file" in capsys.readouterr().err


def test_looping_replay_shifts_timestamps_forward_and_never_closes(tmp_path: Path) -> None:
    ticks = [
        Tick(v=1, src="x", sym="HOSE:VNM", ts=1_000 + i * 10, px=100, vol=1, side=Side.B)
        for i in range(2)
    ]
    path = tmp_path / "ticks.parquet"
    write_ticks_parquet(path, ticks)
    items = asyncio.run(_take(ReplaySource(path, speed=60, loop=True), 7))
    assert isinstance(items[0], SessionEvent)
    looped = [item for item in items if isinstance(item, Tick)]
    assert len(looped) == 6
    stamps = [tick.ts for tick in looped]
    assert stamps == sorted(set(stamps))
    assert not any(isinstance(i, SessionEvent) and i.phase == Phase.CLOSED for i in items)


def test_binance_queue_overflow_drops_and_survives() -> None:
    sockets = [_Socket([FRAME] * 5, None)]
    source = BinanceSource(["BTCUSDT"], connect=lambda _: sockets.pop(0), queue_limit=2)

    async def go() -> list[SourceItem]:
        stream = source.stream()
        first = await anext(stream)
        await asyncio.sleep(0.05)  # let the bridge overflow while we are not consuming
        second = await anext(stream)
        await stream.aclose()  # type: ignore[attr-defined]
        return [first, second]

    items = asyncio.run(asyncio.wait_for(go(), timeout=5))
    assert all(isinstance(item, Tick) for item in items)


def test_cli_ingest_allows_replay_pair_with_distinct_files(
    capsys: pytest.CaptureFixture[str],
) -> None:
    from gemtrade_data.cli import main

    assert main(["ingest", "--primary", "replay", "--replay-file", "a", "--standby", "replay"]) == 1
    assert "--standby-file" in capsys.readouterr().err

import asyncio
import contextlib
from collections.abc import AsyncIterator, Sequence
from pathlib import Path
from typing import Protocol

import websockets

from gemtrade_data.contracts._generated import Phase, SessionEvent, Tick
from gemtrade_data.marketdata.binance import Connect, run_trade_stream
from gemtrade_data.marketdata.replay import load_replay_ticks, replay_waits

QUEUE_LIMIT = 100_000


class Disconnected:
    """Sentinel a source yields each time it loses its upstream connection."""

    def __repr__(self) -> str:
        return "DISCONNECTED"


DISCONNECTED = Disconnected()

SourceItem = Tick | SessionEvent | Disconnected


class TickSource(Protocol):
    """A market-data feed. `stream()` runs forever and reconnects by itself.

    Disconnects are signalled in-band by yielding `DISCONNECTED` (not by raising), so one stream
    can report many drops. A stream that ends or raises is treated as a final disconnect.
    """

    name: str

    def stream(self) -> AsyncIterator[SourceItem]: ...


class BinanceSource:
    name = "binance"

    def __init__(self, symbols: Sequence[str], connect: Connect = websockets.connect) -> None:
        self._symbols = symbols
        self._connect = connect

    async def stream(self) -> AsyncIterator[SourceItem]:
        queue: asyncio.Queue[SourceItem] = asyncio.Queue(maxsize=QUEUE_LIMIT)
        runner = asyncio.create_task(
            run_trade_stream(
                self._symbols,
                queue.put_nowait,
                connect=self._connect,
                on_disconnect=lambda: queue.put_nowait(DISCONNECTED),
            )
        )
        try:
            while True:
                getter = asyncio.ensure_future(queue.get())
                await asyncio.wait({getter, runner}, return_when=asyncio.FIRST_COMPLETED)
                if getter.done():
                    yield getter.result()
                    continue
                getter.cancel()
                runner.result()  # raises the runner's error; a clean end is unexpected too
                return
        finally:
            runner.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await runner


class ReplaySource:
    name = "replay"

    def __init__(self, path: Path, speed: int = 1, market: str | None = None) -> None:
        self._path = path
        self._speed = speed
        self._market = market

    async def stream(self) -> AsyncIterator[SourceItem]:
        ticks = load_replay_ticks(self._path)
        waits = replay_waits([tick.ts for tick in ticks], self._speed)
        market = self._market or ticks[0].sym.split(":", 1)[0]
        yield _session(market, Phase.CONT, ticks[0].ts)
        for tick, wait in zip(ticks, waits, strict=True):
            await asyncio.sleep(wait)
            yield tick
        yield _session(market, Phase.CLOSED, ticks[-1].ts)


def _session(market: str, phase: Phase, ts: int) -> SessionEvent:
    return SessionEvent(v=1, kind="session", market=market, phase=phase, ts=ts)

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator, Sequence
from pathlib import Path
from typing import Protocol, runtime_checkable

import websockets

from gemtrade_data.contracts import ForeignFlow
from gemtrade_data.contracts._generated import Phase, SessionEvent, Tick
from gemtrade_data.marketdata.binance import Connect, run_trade_stream
from gemtrade_data.marketdata.replay import default_replay_market, load_replay_ticks, replay_waits

QUEUE_LIMIT = 100_000

logger = logging.getLogger(__name__)


class Disconnected:
    """Sentinel a source yields each time it loses its upstream connection."""

    def __repr__(self) -> str:
        return "DISCONNECTED"


DISCONNECTED = Disconnected()


class Heartbeat:
    """Sentinel for a frame that proves the upstream is alive but carries no market data
    (a ping/pong). Counts for failover liveness, never as a trade."""

    def __repr__(self) -> str:
        return "HEARTBEAT"


HEARTBEAT = Heartbeat()

SourceItem = Tick | SessionEvent | ForeignFlow | Disconnected | Heartbeat


class TickSource(Protocol):
    """A market-data feed. `stream()` runs forever and reconnects by itself.

    Disconnects are signalled in-band by yielding `DISCONNECTED` (not by raising), so one stream
    can report many drops. A stream that ends or raises is treated as a final disconnect.

    Optional attribute `authoritative_sessions` (default False): True when the source's
    SessionEvents describe the live market, so the ingestor forwards them even while the
    source is standby. Replay and crypto feeds leave it False: theirs count only when active.
    """

    name: str

    def stream(self) -> AsyncIterator[SourceItem]: ...


@runtime_checkable
class SubscribableSource(Protocol):
    """A source whose symbol subscription can be updated while running (e.g. futures alias roll)."""

    def subscribe(self, symbols: Sequence[str]) -> None: ...

    def unsubscribe(self, symbols: Sequence[str]) -> None: ...


class QueueBridge:
    """Feeds a source's queue without ever raising: a slow consumer must not kill the feed."""

    def __init__(self, queue: "asyncio.Queue[SourceItem]", source: str) -> None:
        self._queue = queue
        self._source = source
        self._overflowing = False

    def offer(self, item: Tick | SessionEvent | ForeignFlow | Heartbeat) -> None:
        try:
            self._queue.put_nowait(item)
        except asyncio.QueueFull:
            if not self._overflowing:
                logger.warning("%s queue full; dropping events until it drains", self._source)
            self._overflowing = True
        else:
            self._overflowing = False

    def offer_disconnect(self) -> None:
        # The disconnect marker drives failover, so it displaces the oldest queued item.
        while True:
            try:
                self._queue.put_nowait(DISCONNECTED)
                return
            except asyncio.QueueFull:
                self._queue.get_nowait()


class BinanceSource:
    name = "binance"

    def __init__(
        self,
        symbols: Sequence[str],
        connect: Connect = websockets.connect,
        queue_limit: int = QUEUE_LIMIT,
    ) -> None:
        self._symbols = symbols
        self._connect = connect
        self._queue_limit = queue_limit

    async def stream(self) -> AsyncIterator[SourceItem]:
        queue: asyncio.Queue[SourceItem] = asyncio.Queue(maxsize=self._queue_limit)
        bridge = QueueBridge(queue, self.name)
        runner = asyncio.create_task(
            run_trade_stream(
                self._symbols,
                bridge.offer,
                connect=self._connect,
                on_disconnect=bridge.offer_disconnect,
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
    def __init__(
        self,
        path: Path,
        speed: int = 1,
        market: str | None = None,
        *,
        name: str = "replay",
        loop: bool = False,
    ) -> None:
        """`loop` repeats the file with timestamps shifted forward and never emits CLOSED,
        so a dev feed looks like a live one that does not end."""
        self.name = name
        self._path = path
        self._speed = speed
        self.market = market
        self._loop = loop

    async def stream(self) -> AsyncIterator[SourceItem]:
        ticks = load_replay_ticks(self._path)
        waits = replay_waits([tick.ts for tick in ticks], self._speed)
        market = self.market or default_replay_market(ticks)
        yield _session(market, Phase.CONT, ticks[0].ts)
        span = max(t.ts for t in ticks) - min(t.ts for t in ticks) + 1
        offset = 0
        while True:
            for tick, wait in zip(ticks, waits, strict=True):
                await asyncio.sleep(wait)
                yield tick if offset == 0 else tick.model_copy(update={"ts": tick.ts + offset})
            if not self._loop:
                break
            offset += span
        yield _session(market, Phase.CLOSED, ticks[-1].ts)


def _session(market: str, phase: Phase, ts: int) -> SessionEvent:
    return SessionEvent(v=1, kind="session", market=market, phase=phase, ts=ts)

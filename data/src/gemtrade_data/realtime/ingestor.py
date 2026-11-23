import asyncio
import contextlib
import logging
from collections.abc import Sequence
from typing import Protocol

from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, SourceSwitchEvent, Tick
from gemtrade_data.marketdata.clock import MarketClock
from gemtrade_data.realtime.dedupe import Deduper
from gemtrade_data.realtime.failover import FailoverController, SwitchDecision
from gemtrade_data.realtime.session_hours import TradingCalendar, in_session
from gemtrade_data.realtime.sources import Disconnected, SourceItem, TickSource

logger = logging.getLogger(__name__)

CHECK_INTERVAL_S = 1.0
MS_PER_SECOND = 1000


class IngestBus(Protocol):
    def publish_tick(self, tick: Tick) -> str: ...

    def publish_sys(self, message: SessionEvent | ClockEvent | SourceSwitchEvent) -> int: ...


class _Ingestor:
    def __init__(
        self,
        controller: FailoverController,
        bus: IngestBus,
        clock: MarketClock,
        calendar: TradingCalendar,
        deduper: Deduper,
    ) -> None:
        self._controller = controller
        self._bus = bus
        self._clock = clock
        self._calendar = calendar
        self._deduper = deduper

    def _now_ms(self) -> int:
        return int(self._clock.now().timestamp() * MS_PER_SECOND)

    def handle(self, source: str, item: SourceItem) -> None:
        now_ms = self._now_ms()
        if isinstance(item, Disconnected):
            logger.warning("source %s disconnected", source)
            self._controller.on_disconnect(source, now_ms)
            return
        if isinstance(item, Tick):
            # Standby ticks still prove it is alive, but never reach the bus.
            self._controller.on_message(source, now_ms)
        if self._controller.active != source:
            return
        if isinstance(item, Tick):
            if not self._deduper.seen(item, now_ms):
                self._bus.publish_tick(item)
        else:
            self._bus.publish_sys(item)

    def check(self) -> SwitchDecision | None:
        now = self._clock.now()
        decision = self._controller.tick(self._now_ms(), in_session(now, self._calendar))
        if decision is not None:
            self._bus.publish_sys(
                SourceSwitchEvent.model_validate(
                    {
                        "v": 1,
                        "kind": "source_switch",
                        "from": decision.from_source,
                        "to": decision.to_source,
                        "ts": self._now_ms(),
                    }
                )
            )
        return decision

    def lost(self, source: str) -> None:
        self._controller.on_disconnect(source, self._now_ms())


async def _consume(source: TickSource, ingestor: _Ingestor) -> None:
    iterator = source.stream().__aiter__()
    while True:
        try:
            item = await anext(iterator)
        except StopAsyncIteration:
            logger.warning("source %s ended", source.name)
            break
        except Exception:
            # A crashing feed is a failover trigger, not a reason to stop the other one.
            logger.exception("source %s crashed", source.name)
            break
        ingestor.handle(source.name, item)
    ingestor.lost(source.name)


async def _consume_all(sources: Sequence[TickSource], ingestor: _Ingestor) -> None:
    await asyncio.gather(*(_consume(source, ingestor) for source in sources))


async def _check_forever(ingestor: _Ingestor, interval_s: float) -> None:
    while True:
        await asyncio.sleep(interval_s)
        ingestor.check()


async def run_ingestor(
    sources: Sequence[TickSource],
    controller: FailoverController,
    bus: IngestBus,
    clock: MarketClock,
    *,
    calendar: TradingCalendar,
    check_interval_s: float = CHECK_INTERVAL_S,
    deduper: Deduper | None = None,
) -> None:
    """Run every source side by side and publish only what `controller.active` produces.

    Returns when all sources have ended; bus errors (e.g. a full Valkey) stop the run.
    """
    ingestor = _Ingestor(controller, bus, clock, calendar, deduper or Deduper())
    consumers = asyncio.create_task(_consume_all(sources, ingestor))
    checker = asyncio.create_task(_check_forever(ingestor, check_interval_s))
    try:
        await asyncio.wait({consumers, checker}, return_when=asyncio.FIRST_COMPLETED)
        if checker.done():
            checker.result()
        await consumers
    finally:
        consumers.cancel()
        checker.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await asyncio.gather(consumers, checker, return_exceptions=True)

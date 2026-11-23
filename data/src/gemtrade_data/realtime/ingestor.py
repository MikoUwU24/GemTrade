import asyncio
import datetime
import logging
from collections.abc import Sequence
from typing import Protocol

from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, SourceSwitchEvent, Tick
from gemtrade_data.marketdata.clock import MarketClock
from gemtrade_data.realtime.dedupe import Deduper
from gemtrade_data.realtime.failover import FailoverController, SwitchDecision
from gemtrade_data.realtime.session_hours import SessionPolicy
from gemtrade_data.realtime.sources import Disconnected, SourceItem, TickSource

logger = logging.getLogger(__name__)

CHECK_INTERVAL_S = 1.0
MS_PER_SECOND = 1000


class IngestBus(Protocol):
    def publish_tick(self, tick: Tick) -> str: ...

    def publish_sys(self, message: SessionEvent | ClockEvent | SourceSwitchEvent) -> int: ...


def _to_ms(moment: datetime.datetime) -> int:
    return int(moment.timestamp() * MS_PER_SECOND)


class _Ingestor:
    def __init__(
        self,
        controller: FailoverController,
        bus: IngestBus,
        clock: MarketClock,
        session: SessionPolicy,
        deduper: Deduper,
    ) -> None:
        self._controller = controller
        self._bus = bus
        self._clock = clock
        self._session = session
        self._deduper = deduper

    def handle(self, source: str, item: SourceItem) -> None:
        now_ms = _to_ms(self._clock.now())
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
            if not self._deduper.seen(item, source, now_ms):
                self._bus.publish_tick(item)
        else:
            self._bus.publish_sys(item)

    def check(self) -> SwitchDecision | None:
        now = self._clock.now()
        now_ms = _to_ms(now)
        decision = self._controller.tick(now_ms, self._session(now))
        if decision is not None:
            self._bus.publish_sys(
                SourceSwitchEvent.model_validate(
                    {
                        "v": 1,
                        "kind": "source_switch",
                        "from": decision.from_source,
                        "to": decision.to_source,
                        "ts": now_ms,
                    }
                )
            )
        return decision

    def lost(self, source: str) -> None:
        self._controller.on_disconnect(source, _to_ms(self._clock.now()))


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
    session: SessionPolicy,
    check_interval_s: float = CHECK_INTERVAL_S,
    deduper: Deduper | None = None,
) -> None:
    """Run every source side by side and publish only what `controller.active` produces.

    Returns when all sources have ended; any other failure (e.g. a full Valkey) cancels every
    task and is re-raised.
    """
    ingestor = _Ingestor(controller, bus, clock, session, deduper or Deduper())
    try:
        async with asyncio.TaskGroup() as group:
            checker = group.create_task(_check_forever(ingestor, check_interval_s))
            consumers = [group.create_task(_consume(source, ingestor)) for source in sources]
            await asyncio.wait(consumers)
            checker.cancel()
    except ExceptionGroup as failure:
        raise failure.exceptions[0] from failure

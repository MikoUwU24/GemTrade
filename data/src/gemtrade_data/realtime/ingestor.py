import asyncio
import datetime
import logging
from collections import deque
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Protocol

import redis

from gemtrade_data.adapters.base import SourceAuthError
from gemtrade_data.contracts import ForeignFlow
from gemtrade_data.contracts._generated import (
    ClockEvent,
    SessionEvent,
    SourceSwitchEvent,
    Tick,
)
from gemtrade_data.marketdata.clock import MarketClock
from gemtrade_data.realtime.alias_resolver import AliasResolver
from gemtrade_data.realtime.dedupe import Deduper
from gemtrade_data.realtime.failover import FailoverController, SwitchDecision
from gemtrade_data.realtime.foreign_poller import ForeignPoller, ForeignWriter
from gemtrade_data.realtime.seq_marks import SeqHighWater, SeqMarks
from gemtrade_data.realtime.session_hours import LivePhases, SessionPolicy
from gemtrade_data.realtime.sources import (
    Disconnected,
    Heartbeat,
    SourceItem,
    SubscribableSource,
    TickSource,
)

logger = logging.getLogger(__name__)

CHECK_INTERVAL_S = 1.0
# The VN feeds' hours follow HOSE (session_hours.SESSIONS); its live phase overrides them.
SESSION_MARKET = "HOSE"
MS_PER_SECOND = 1000
# One pipelined XADD per batch: per-tick round trips cap a burst (ATC peaks ~1,500 ticks/s)
# at the Valkey latency. The interval bounds the extra latency a tick can pick up.
FLUSH_BATCH_SIZE = 500
FLUSH_INTERVAL_S = 0.005
# A seq-deduped standby's recent ticks are held so a switch can publish what the old source
# never delivered (e.g. trades after rest_poll's last round). Covers the REST lag (13-20 s)
# plus a slow poll interval; the cap bounds memory at the ATC peak.
HOLD_WINDOW_MS = 120_000
HOLD_LIMIT = 200_000


class IngestBus(Protocol):
    def publish_ticks(
        self, ticks: Sequence[Tick], seq_marks: SeqMarks | None = None
    ) -> list[str]: ...

    def publish_sys(self, message: SessionEvent | ClockEvent | SourceSwitchEvent) -> int: ...

    def set_active_source(self, name: str, ts: int) -> None: ...


def _to_ms(moment: datetime.datetime) -> int:
    return int(moment.timestamp() * MS_PER_SECOND)


@dataclass
class _Dedupe:
    """Boundary dedupe. Sources flagged `seq_dedupe` (DNSE-backed: `seq` is the cumulative
    volume) share one high-water mark; the others (binance, replay, whose seq can repeat when a
    replay loops) use the (sym, ts, px, vol) arrival window."""

    window: Deduper
    marks: SeqHighWater
    seq_sources: frozenset[str]
    held: dict[str, deque[tuple[int, Tick]]] = field(default_factory=dict)

    def hold(self, source: str, tick: Tick, now_ms: int) -> None:
        queue = self.held.setdefault(source, deque())
        queue.append((now_ms, tick))
        while queue and (len(queue) > HOLD_LIMIT or now_ms - queue[0][0] > HOLD_WINDOW_MS):
            queue.popleft()

    def release(self, source: str) -> list[Tick]:
        """The held ticks of a source becoming active that are above the mark."""
        held = self.held.pop(source, deque())
        return [tick for _, tick in held if self.marks.admit(tick)]


class _Ingestor:
    def __init__(
        self,
        controller: FailoverController,
        bus: IngestBus,
        clock: MarketClock,
        session: SessionPolicy,
        dedupe: _Dedupe,
        authoritative: frozenset[str] = frozenset(),
        phases: LivePhases | None = None,
        foreign_store: ForeignWriter | None = None,
    ) -> None:
        self._controller = controller
        self._foreign_store = foreign_store
        self._authoritative = authoritative
        self._bus = bus
        self._clock = clock
        self._session = session
        self._dedupe = dedupe
        self._pending: list[Tick] = []
        self._phases = phases if phases is not None else LivePhases()
        self._has_pending = asyncio.Event()

    def handle(self, source: str, item: SourceItem) -> None:
        if isinstance(item, ForeignFlow):
            # Sparse independent snapshots must never mask a silent tick feed.
            if self._foreign_store is None:
                logger.warning("foreign snapshot for %s without a configured store", item.symbol)
                return
            try:
                self._foreign_store.write(item)
            except redis.RedisError:
                logger.exception("could not store foreign snapshot for %s", item.symbol)
            return
        now_ms = _to_ms(self._clock.now())
        if isinstance(item, Disconnected):
            logger.warning("source %s disconnected", source)
            self._controller.on_disconnect(source, now_ms)
            return
        if isinstance(item, Heartbeat):
            # A ping/pong proves the socket, not the feed (§5.7.1: no data for 30 s switches).
            self._controller.on_heartbeat(source, now_ms)
            return
        # Data frames are liveness: trades, index snapshots (every ~5 s, also in ATO/ATC when
        # no trade matches) and phases. Standby ticks count too, but never reach the bus here.
        self._controller.on_message(source, now_ms)
        if isinstance(item, SessionEvent):
            if source in self._authoritative or source == self._controller.active:
                self._forward_session(item)
            return
        if source in self._dedupe.seq_sources:
            self._handle_seq_tick(source, item, now_ms)
        elif self._controller.active == source and not self._dedupe.window.seen(
            item, source, now_ms
        ):
            self._queue_tick(item)

    def _handle_seq_tick(self, source: str, tick: Tick, now_ms: int) -> None:
        if self._controller.active != source:
            self._dedupe.hold(source, tick, now_ms)
        elif self._dedupe.marks.admit(tick):
            self._queue_tick(tick)

    def _forward_session(self, event: SessionEvent) -> None:
        """Phases are market facts: forwarded from the active source and from any source that
        reports the live market (a standby's REST seed may be the only one after a failover),
        once per change per market. An event older than the last published one for its market
        is stale (a REST snapshot taken just before a pushed transition) and is dropped."""
        if self._phases.record(event):
            self._publish_sys(event)

    def flush(self) -> None:
        """Publish queued ticks; failover and dedupe decisions were made when they arrived."""
        self._has_pending.clear()
        if not self._pending:
            return
        batch, self._pending = self._pending, []
        self._bus.publish_ticks(batch, seq_marks=self._dedupe.marks.take_changes())

    async def wait_pending(self) -> None:
        await self._has_pending.wait()

    def _queue_tick(self, tick: Tick) -> None:
        self._pending.append(tick)
        if len(self._pending) >= FLUSH_BATCH_SIZE:
            self.flush()
        else:
            self._has_pending.set()

    def _publish_sys(self, message: SessionEvent | ClockEvent | SourceSwitchEvent) -> None:
        # Consumers must see every tick that came before a session change or a switch.
        self.flush()
        self._bus.publish_sys(message)

    def check(self) -> SwitchDecision | None:
        now = self._clock.now()
        now_ms = _to_ms(now)
        in_session = self._session(now) or self._phases.is_open(SESSION_MARKET, now)
        decision = self._controller.tick(now_ms, in_session)
        if decision is not None:
            self._publish_sys(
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
            for tick in self._dedupe.release(decision.to_source):
                self._queue_tick(tick)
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
        except SourceAuthError:
            # Fatal auth failure (e.g. bad API key/signature): exit non-zero so the
            # container restart policy applies instead of leaving a half-alive ingestor.
            logger.error("source %s fatal auth failure; stopping ingestor", source.name)
            raise
        except Exception:
            # A crashing feed is a failover trigger, not a reason to stop the other one.
            logger.exception("source %s crashed", source.name)
            break
        ingestor.handle(source.name, item)
    ingestor.lost(source.name)


async def _refresh_aliases(
    resolver: AliasResolver, sources: Sequence[TickSource], trading_date: datetime.date
) -> None:
    change = await asyncio.to_thread(resolver.refresh, trading_date)
    if change is None:
        return
    for source in sources:
        if isinstance(source, SubscribableSource):
            if change.removed:
                source.unsubscribe(change.removed)
            if change.added:
                source.subscribe(change.added)


async def _check_forever(
    ingestor: _Ingestor,
    interval_s: float,
    *,
    clock: MarketClock,
    sources: Sequence[TickSource],
    alias_resolver: AliasResolver | None,
    last_date: datetime.date,
) -> None:
    current_date = last_date
    while True:
        await asyncio.sleep(interval_s)
        ingestor.check()
        if alias_resolver is not None:
            today = clock.trading_date()
            if today != current_date:
                current_date = today
                await _refresh_aliases(alias_resolver, sources, today)


async def _flush_forever(ingestor: _Ingestor, interval_s: float) -> None:
    while True:
        await ingestor.wait_pending()
        await asyncio.sleep(interval_s)
        ingestor.flush()


async def run_ingestor(
    sources: Sequence[TickSource],
    controller: FailoverController,
    bus: IngestBus,
    clock: MarketClock,
    *,
    session: SessionPolicy,
    check_interval_s: float = CHECK_INTERVAL_S,
    deduper: Deduper | None = None,
    flush_interval_s: float = FLUSH_INTERVAL_S,
    phases: LivePhases | None = None,
    seq_marks: SeqHighWater | None = None,
    alias_resolver: AliasResolver | None = None,
    foreign_store: ForeignWriter | None = None,
    foreign_poller: ForeignPoller | None = None,
) -> None:
    """Run every source side by side and publish only what `controller.active` produces.

    Returns when all sources have ended; any other failure (e.g. a full Valkey) cancels every
    task and is re-raised. `phases` receives every forwarded phase; a live ATO/CONT/ATC on
    HOSE counts as in session whatever `session` says. `seq_marks` carries the DNSE seq
    high-water marks a previous process persisted. `alias_resolver`, when given, refreshes
    continuous-futures aliases at start and whenever `clock.trading_date()` advances.
    """
    authoritative = frozenset(
        source.name for source in sources if getattr(source, "authoritative_sessions", False)
    )
    dedupe = _Dedupe(
        window=deduper or Deduper(),
        marks=seq_marks if seq_marks is not None else SeqHighWater(),
        seq_sources=frozenset(
            source.name for source in sources if getattr(source, "seq_dedupe", False)
        ),
    )
    ingestor = _Ingestor(
        controller, bus, clock, session, dedupe, authoritative, phases, foreign_store
    )
    start_date = clock.trading_date()
    if alias_resolver is not None:
        await _refresh_aliases(alias_resolver, sources, start_date)
    bus.set_active_source(controller.active, _to_ms(clock.now()))
    try:
        async with asyncio.TaskGroup() as group:
            checker = group.create_task(
                _check_forever(
                    ingestor,
                    check_interval_s,
                    clock=clock,
                    sources=sources,
                    alias_resolver=alias_resolver,
                    last_date=start_date,
                )
            )
            flusher = group.create_task(_flush_forever(ingestor, flush_interval_s))
            poller = group.create_task(foreign_poller.run()) if foreign_poller else None
            consumers = [group.create_task(_consume(source, ingestor)) for source in sources]
            await asyncio.wait(consumers)
            if poller:
                poller.cancel()
            checker.cancel()
            flusher.cancel()
            ingestor.flush()
    except ExceptionGroup as failure:
        raise failure.exceptions[0] from failure
    except asyncio.CancelledError:
        # Stopping (Ctrl-C, shutdown): what was accepted before the stop still goes out, but a
        # failing bus must not turn the cancellation into a different error.
        try:
            ingestor.flush()
        except Exception:
            logger.exception("final flush on shutdown failed; queued ticks are lost")
        raise

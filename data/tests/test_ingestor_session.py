import asyncio
import contextlib
import datetime
from collections.abc import AsyncIterator, Callable, Sequence

from gemtrade_data.contracts._generated import (
    ClockEvent,
    Phase,
    SessionEvent,
    Side,
    SourceSwitchEvent,
    Tick,
)
from gemtrade_data.realtime.failover import FailoverController
from gemtrade_data.realtime.ingestor import run_ingestor
from gemtrade_data.realtime.session_hours import LivePhases
from gemtrade_data.realtime.sources import SourceItem

TUESDAY_10_VN = datetime.datetime(2026, 11, 24, 3, 0, tzinfo=datetime.UTC)
MS = 1000


class StepClock:
    def __init__(self, start: datetime.datetime = TUESDAY_10_VN) -> None:
        self._now = start

    def advance(self, milliseconds: int) -> None:
        self._now += datetime.timedelta(milliseconds=milliseconds)

    def now(self) -> datetime.datetime:
        return self._now

    def trading_date(self) -> datetime.date:
        return self._now.date()


class SpyBus:
    def __init__(self) -> None:
        self.ticks: list[Tick] = []
        self.sys: list[SessionEvent | ClockEvent | SourceSwitchEvent] = []
        self.sources: list[tuple[str, int]] = []

    def publish_ticks(self, ticks: Sequence[Tick]) -> list[str]:
        self.ticks.extend(ticks)
        return [str(index) for index in range(len(ticks))]

    def publish_sys(self, message: SessionEvent | ClockEvent | SourceSwitchEvent) -> int:
        self.sys.append(message)
        return 1

    def set_active_source(self, name: str, ts: int) -> None:
        self.sources.append((name, ts))


Step = SourceItem | float | Callable[[], None]


class Scripted:
    def __init__(self, name: str, steps: Sequence[Step], *, authoritative: bool = True) -> None:
        self.name = name
        self.authoritative_sessions = authoritative
        self._steps = steps

    async def stream(self) -> AsyncIterator[SourceItem]:
        for step in self._steps:
            if callable(step):
                step()
            elif isinstance(step, float):
                await asyncio.sleep(step)
            else:
                yield step
            await asyncio.sleep(0)
        await asyncio.sleep(3600)


def tick(src: str, px: int, ts: int = 1_000) -> Tick:
    return Tick(v=1, src=src, sym="FPT", ts=ts, px=px, vol=10, side=Side.B)


def run(
    sources: Sequence[Scripted],
    bus: SpyBus,
    clock: StepClock,
    *,
    session: Callable[[datetime.datetime], bool],
    timeout_s: float = 0.6,
    phases: LivePhases | None = None,
) -> None:
    async def go() -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(
                run_ingestor(
                    sources,
                    FailoverController("primary", "standby"),
                    bus,
                    clock,
                    session=session,
                    check_interval_s=0.01,
                    phases=phases,
                ),
                timeout=timeout_s,
            )

    asyncio.run(go())


def test_live_open_phase_counts_as_in_session_when_the_calendar_says_closed() -> None:
    """C1: no calendar row for today must not keep failover asleep while HOSE trades."""
    clock = StepClock()
    now_ms = int(TUESDAY_10_VN.timestamp() * MS)
    cont = SessionEvent(v=1, kind="session", market="HOSE", phase=Phase.CONT, ts=now_ms)
    primary = Scripted("primary", [cont, tick("primary", 1)])
    standby = Scripted(
        "standby",
        [0.05, lambda: clock.advance(31_000), 0.05, tick("standby", 2), 0.05, tick("standby", 3)],
    )
    bus = SpyBus()
    run([primary, standby], bus, clock, session=lambda _now: False)
    switches = [event for event in bus.sys if isinstance(event, SourceSwitchEvent)]
    assert [(event.from_, event.to) for event in switches] == [("primary", "standby")]


def test_phases_seen_by_the_ingestor_are_shared_with_other_policies() -> None:
    phases = LivePhases()
    now_ms = int(TUESDAY_10_VN.timestamp() * MS)
    cont = SessionEvent(v=1, kind="session", market="HOSE", phase=Phase.CONT, ts=now_ms)
    run([Scripted("primary", [cont])], SpyBus(), StepClock(), session=lambda _now: False,
        timeout_s=0.2, phases=phases)  # fmt: skip
    assert phases.is_open("HOSE", TUESDAY_10_VN)

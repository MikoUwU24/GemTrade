import asyncio
import contextlib
import datetime
from collections.abc import AsyncIterator, Callable, Sequence

import pytest

from gemtrade_data.contracts._generated import (
    ClockEvent,
    Phase,
    SessionEvent,
    Side,
    SourceSwitchEvent,
    Tick,
)
from gemtrade_data.realtime.dnse_stream import DnseStreamAuthError
from gemtrade_data.realtime.failover import FailoverController
from gemtrade_data.realtime.ingestor import run_ingestor
from gemtrade_data.realtime.seq_marks import SeqHighWater, SeqMark, SeqMarks
from gemtrade_data.realtime.session_hours import LivePhases
from gemtrade_data.realtime.sources import DISCONNECTED, HEARTBEAT, SourceItem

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
        self.marks: list[dict[datetime.date, dict[str, SeqMark]]] = []

    def publish_ticks(self, ticks: Sequence[Tick], seq_marks: SeqMarks | None = None) -> list[str]:
        self.ticks.extend(ticks)
        self.marks.append({day: dict(rows) for day, rows in (seq_marks or {}).items()})
        return [str(index) for index in range(len(ticks))]

    def publish_sys(self, message: SessionEvent | ClockEvent | SourceSwitchEvent) -> int:
        self.sys.append(message)
        return 1

    def set_active_source(self, name: str, ts: int) -> None:
        self.sources.append((name, ts))


Step = SourceItem | float | Callable[[], None]


class Scripted:
    def __init__(
        self, name: str, steps: Sequence[Step], *, authoritative: bool = True, seq: bool = False
    ) -> None:
        self.name = name
        self.authoritative_sessions = authoritative
        self.seq_dedupe = seq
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


TRADE_TS = int(TUESDAY_10_VN.timestamp() * MS)


def trade(src: str, seq: int) -> Tick:
    return Tick(v=1, src=src, sym="FPT", ts=TRADE_TS + seq, px=seq, vol=10, side=Side.B, seq=seq)


def run(
    sources: Sequence[Scripted],
    bus: SpyBus,
    clock: StepClock,
    *,
    session: Callable[[datetime.datetime], bool],
    timeout_s: float = 0.6,
    phases: LivePhases | None = None,
    seq_marks: SeqHighWater | None = None,
) -> None:
    async def go() -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(
                run_ingestor(
                    sources,
                    FailoverController("primary", "standby" if len(sources) > 1 else None),
                    bus,
                    clock,
                    session=session,
                    check_interval_s=0.01,
                    phases=phases,
                    seq_marks=seq_marks,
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
    run(
        [Scripted("primary", [cont])],
        SpyBus(),
        StepClock(),
        session=lambda _now: False,
        timeout_s=0.2,
        phases=phases,
    )
    assert phases.is_open("HOSE", TUESDAY_10_VN)


def _published(bus: SpyBus) -> list[tuple[str, int | None]]:
    return [(item.src, item.seq) for item in bus.ticks]


def test_rest_poll_repeating_primary_trades_15s_later_is_dropped_by_seq() -> None:
    """I2: REST lags 13-20 s, past any arrival window; the seq mark still catches it."""
    clock = StepClock()
    primary = Scripted(
        "primary",
        [trade("dnse", 10), trade("dnse", 20), trade("dnse", 30), 0.05, DISCONNECTED],
        seq=True,
    )
    standby = Scripted(
        "standby",
        [
            0.1,
            lambda: clock.advance(15_000),
            trade("rest_poll", 20),
            trade("rest_poll", 30),
            trade("rest_poll", 40),
        ],
        seq=True,
    )
    bus = SpyBus()
    run([primary, standby], bus, clock, session=lambda _now: True)
    assert _published(bus) == [("dnse", 10), ("dnse", 20), ("dnse", 30), ("rest_poll", 40)]


def test_switch_back_publishes_the_primary_trades_the_standby_never_polled() -> None:
    """I2: trades after the standby's last poll arrive on the primary before the switch back;
    they are held and published from the mark on, each exactly once."""
    clock = StepClock()
    standby = Scripted("standby", [trade("rest_poll", 10), trade("rest_poll", 20)], seq=True)

    def advance() -> None:
        clock.advance(25_000)

    later: list[Step] = []
    for seq in (30, 40, 50, 60, 70, 80):
        later += [0.05, advance, 0.05, trade("dnse", seq)]
    primary = Scripted("primary", [DISCONNECTED, 0.1, trade("dnse", 20), *later], seq=True)
    bus = SpyBus()
    run([primary, standby], bus, clock, session=lambda _now: True, timeout_s=1.5)
    assert _published(bus) == [
        ("rest_poll", 10),
        ("rest_poll", 20),
        *[("dnse", seq) for seq in (30, 40, 50, 60, 70, 80)],
    ]
    switches = [
        (event.from_, event.to) for event in bus.sys if isinstance(event, SourceSwitchEvent)
    ]
    assert switches == [("primary", "standby"), ("standby", "primary")]


def test_marks_from_a_previous_process_drop_its_published_trades_and_are_persisted() -> None:
    """I6: a restart's first-connect backfill re-sends what was already in md:ticks."""
    day = TUESDAY_10_VN.date()
    marks = SeqHighWater({day: {"FPT": SeqMark(20, TRADE_TS + 20)}})
    primary = Scripted(
        "primary", [trade("dnse", 10), trade("dnse", 20), trade("dnse", 30)], seq=True
    )
    bus = SpyBus()
    run([primary], bus, StepClock(), session=lambda _now: True, timeout_s=0.3, seq_marks=marks)
    assert _published(bus) == [("dnse", 30)]
    persisted = [rows for rows in bus.marks if rows]
    assert persisted == [{day: {"FPT": SeqMark(30, TRADE_TS + 30)}}]


def test_the_active_source_is_recorded_at_start_and_on_every_switch() -> None:
    clock = StepClock()
    primary = Scripted("primary", [DISCONNECTED])
    standby = Scripted("standby", [0.05, tick("standby", 1)])
    bus = SpyBus()
    run([primary, standby], bus, clock, session=lambda _now: True, timeout_s=0.3)
    now_ms = int(TUESDAY_10_VN.timestamp() * MS)
    assert bus.sources == [("primary", now_ms)]
    assert [(e.from_, e.to) for e in bus.sys if isinstance(e, SourceSwitchEvent)] == [
        ("primary", "standby")
    ]


def test_pongs_alone_do_not_keep_a_dataless_primary_active() -> None:
    """§5.7.1: no data for 30 s in session switches, even while the socket answers pings."""
    clock = StepClock()
    steps: list[Step] = [tick("primary", 1)]
    for _ in range(4):
        steps += [0.05, lambda: clock.advance(10_000), 0.05, HEARTBEAT]
    primary = Scripted("primary", steps)
    standby = Scripted("standby", [0.05, tick("standby", 2)] * 12)
    bus = SpyBus()
    run([primary, standby], bus, clock, session=lambda _now: True, timeout_s=1.2)
    switches = [(e.from_, e.to) for e in bus.sys if isinstance(e, SourceSwitchEvent)]
    assert switches[:1] == [("primary", "standby")]


def index_snapshot(ts: int) -> Tick:
    return Tick(v=1, src="dnse", sym="VNINDEX", ts=ts, px=125_000, vol=0, side=Side.U, seq=7)


def test_index_snapshots_keep_a_tradeless_primary_alive_in_ato() -> None:
    """ATO/ATC have no trades for minutes, but VNINDEX snapshots arrive every ~5 s."""
    clock = StepClock()
    now_ms = int(TUESDAY_10_VN.timestamp() * MS)
    ato = SessionEvent(v=1, kind="session", market="HOSE", phase=Phase.ATO, ts=now_ms)
    steps: list[Step] = [ato]
    for step in range(12):
        steps += [0.03, lambda: clock.advance(5_000), 0.03, index_snapshot(now_ms + step)]
    primary = Scripted("primary", steps)
    standby = Scripted("standby", [0.05, tick("standby", 2)] * 16)
    bus = SpyBus()
    run([primary, standby], bus, clock, session=lambda _now: True, timeout_s=1.2)
    assert [e for e in bus.sys if isinstance(e, SourceSwitchEvent)] == []
    assert {t.src for t in bus.ticks} == {"dnse"}


def test_ingestor_ignores_hnx_post_close_plo_cont_on_same_vn_date() -> None:
    """F7: HNX CLOSED at 14:45 -> CONT at 14:55 (PLO) is dropped; next-day CONT is forwarded."""
    vn_tz = datetime.timezone(datetime.timedelta(hours=7))
    closed_ts = int(datetime.datetime(2026, 11, 30, 14, 45, tzinfo=vn_tz).timestamp() * MS)
    plo_ts = int(datetime.datetime(2026, 11, 30, 14, 55, tzinfo=vn_tz).timestamp() * MS)
    next_open_ts = int(datetime.datetime(2026, 12, 1, 9, 0, tzinfo=vn_tz).timestamp() * MS)

    events = [
        SessionEvent(v=1, kind="session", market="HNX", phase=Phase.CLOSED, ts=closed_ts),
        SessionEvent(v=1, kind="session", market="HNX", phase=Phase.CONT, ts=plo_ts),
        SessionEvent(v=1, kind="session", market="HNX", phase=Phase.CONT, ts=next_open_ts),
    ]
    bus = SpyBus()
    run([Scripted("primary", events)], bus, StepClock(), session=lambda _now: False, timeout_s=0.3)
    hnx_phases = [
        (e.phase, e.ts) for e in bus.sys if isinstance(e, SessionEvent) and e.market == "HNX"
    ]
    assert hnx_phases == [(Phase.CLOSED, closed_ts), (Phase.CONT, next_open_ts)]


def test_fatal_auth_error_propagates_out_of_run_ingestor() -> None:
    """F8: non-skew auth rejection must fail fast instead of running half-alive on standby."""

    class FailingAuthSource:
        name = "primary"
        authoritative_sessions = True
        seq_dedupe = True

        async def stream(self) -> AsyncIterator[SourceItem]:
            raise DnseStreamAuthError("DNSE stream rejected auth (AUTH_FAILED: invalid signature)")
            yield DISCONNECTED  # pragma: no cover

    standby = Scripted("standby", [0.05, tick("standby", 1)])
    bus = SpyBus()

    async def go() -> None:
        await asyncio.wait_for(
            run_ingestor(
                [FailingAuthSource(), standby],
                FailoverController("primary", "standby"),
                bus,
                StepClock(),
                session=lambda _now: True,
                check_interval_s=0.01,
            ),
            timeout=1.0,
        )

    with pytest.raises(DnseStreamAuthError, match="invalid signature"):
        asyncio.run(go())

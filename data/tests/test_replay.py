from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from gemtrade_data.cli import main
from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, Tick
from gemtrade_data.marketdata.clock import ReplayClock
from gemtrade_data.marketdata.parquet_ticks import write_ticks_parquet
from gemtrade_data.marketdata.replay import load_replay_ticks, replay_waits, run_replay


class FakeBus:
    def __init__(self) -> None:
        self.ticks: list[Tick] = []
        self.sys: list[SessionEvent | ClockEvent] = []

    def publish_tick(self, tick: Tick) -> str:
        self.ticks.append(tick)
        return "0-0"

    def publish_sys(self, message: SessionEvent | ClockEvent) -> int:
        self.sys.append(message)
        return 0


class FakeWall:
    def __init__(self) -> None:
        self.t = 100.0

    def now(self) -> float:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t += seconds


class SlowBus(FakeBus):
    def __init__(self, wall: FakeWall, cost: float, fail_on: int | None = None) -> None:
        super().__init__()
        self._wall, self._cost, self._fail_on = wall, cost, fail_on

    def publish_tick(self, tick: Tick) -> str:
        if self._fail_on is not None and len(self.ticks) + 1 == self._fail_on:
            raise RuntimeError("boom")
        self._wall.advance(self._cost)
        return super().publish_tick(tick)


def _tick(ts: int) -> Tick:
    return Tick(v=1, src="binance", sym="BINANCE:BTCUSDT", ts=ts, px=1, vol=1, side="B")


def test_replay_waits_scales_caps_and_clamps() -> None:
    assert replay_waits([0, 1000, 1000, 500, 600000], speed=10) == [0, 0.1, 0, 0, 5.0]


def test_replay_waits_rejects_bad_speed() -> None:
    with pytest.raises(ValueError, match="speed"):
        replay_waits([0, 1], speed=5)


def test_run_replay_publishes_events_and_sleeps() -> None:
    ts_list = [1_000, 1_400, 2_100, 2_100, 1_900, 9_000]
    bus, clock, slept = FakeBus(), ReplayClock(), []
    wall = FakeWall()
    report = run_replay(
        [_tick(t) for t in ts_list],
        bus,
        clock,
        speed=10,
        sleep=lambda s: (slept.append(s), wall.advance(s))[0],
        monotonic=wall.now,
    )
    assert report.ticks_published == len(ts_list) == len(bus.ticks)
    clock_events = [m for m in bus.sys if isinstance(m, ClockEvent)]
    assert report.clock_events == len(clock_events) == 3  # replay seconds 1, 2 and 9
    sessions = [m for m in bus.sys if isinstance(m, SessionEvent)]
    assert [s.phase for s in sessions] == ["CONT", "CLOSED"]
    assert sessions[0].market == "BINANCE"
    assert bus.sys[0] is sessions[0] and bus.sys[-1] is sessions[1]
    assert sum(slept) == pytest.approx(sum(replay_waits(ts_list, 10)))
    assert clock.now().timestamp() == 9.0
    stamps = [e.ts for e in clock_events]
    assert stamps == sorted(stamps)


def test_load_replay_ticks_missing_column(tmp_path: Path) -> None:
    path = tmp_path / "bad.parquet"
    pq.write_table(pa.table({"ts": [1], "sym": ["BINANCE:X"]}), path)
    with pytest.raises(ValueError) as err:
        load_replay_ticks(path)
    assert str(path) in str(err.value) and "px" in str(err.value)


def test_load_replay_ticks_empty(tmp_path: Path) -> None:
    path = tmp_path / "empty.parquet"
    write_ticks_parquet(path, [])
    with pytest.raises(ValueError, match="empty"):
        load_replay_ticks(path)


def test_cli_replay_bad_file_exits_1(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = tmp_path / "bad.parquet"
    pq.write_table(pa.table({"ts": [1]}), path)
    assert main(["md", "replay", "--file", str(path), "--speed", "10"]) == 1
    assert str(path) in capsys.readouterr().err


def test_no_accumulated_drift_with_slow_publish() -> None:
    ts_list = [i * 1000 for i in range(50)]
    wall = FakeWall()
    bus = SlowBus(wall, cost=0.05)
    report = run_replay(
        [_tick(t) for t in ts_list],
        bus,
        ReplayClock(),
        speed=10,
        sleep=wall.advance,
        monotonic=wall.now,
    )
    assert report.wall_seconds <= sum(replay_waits(ts_list, 10)) + 0.05 + 1e-9


def test_closed_published_when_publish_fails_midway() -> None:
    wall = FakeWall()
    bus = SlowBus(wall, cost=0.0, fail_on=3)
    with pytest.raises(RuntimeError, match="boom"):
        run_replay(
            [_tick(t) for t in (1000, 2000, 3000, 4000)],
            bus,
            ReplayClock(),
            speed=10,
            sleep=wall.advance,
            monotonic=wall.now,
        )
    sessions = [m for m in bus.sys if isinstance(m, SessionEvent)]
    assert [s.phase for s in sessions] == ["CONT", "CLOSED"]
    assert sessions[-1].ts == 3000


def test_closed_carries_first_tick_ts_when_failing_before_first_advance() -> None:
    bus = FakeBus()
    readings = iter([100.0, 99.0])

    def failing_sleep(_: float) -> None:
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError, match="boom"):
        run_replay(
            [_tick(t) for t in (5000, 9000)],
            bus,
            ReplayClock(),
            speed=1,
            sleep=failing_sleep,
            monotonic=lambda: next(readings),
        )
    sessions = [m for m in bus.sys if isinstance(m, SessionEvent)]
    assert [s.phase for s in sessions] == ["CONT", "CLOSED"]
    assert sessions[-1].ts == 5000

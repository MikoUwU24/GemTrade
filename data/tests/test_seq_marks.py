import datetime

import pytest
import redis

from gemtrade_data.contracts._generated import Side, Tick
from gemtrade_data.marketdata.bus import TickBus
from gemtrade_data.realtime.seq_marks import SeqHighWater, SeqMark, load_seq_marks, seq_key

# 2026-11-24 10:00 VN
TS = int(datetime.datetime(2026, 11, 24, 3, 0, tzinfo=datetime.UTC).timestamp() * 1000)
DAY = datetime.date(2026, 11, 24)


def _tick(seq: int | None, *, vol: int = 10, ts: int = TS, sym: str = "FPT") -> Tick:
    return Tick(v=1, src="dnse", sym=sym, ts=ts, px=1, vol=vol, side=Side.B, seq=seq)


def test_ticks_at_or_below_the_mark_are_dropped() -> None:
    marks = SeqHighWater()
    assert marks.admit(_tick(10))
    assert marks.admit(_tick(20))
    assert not marks.admit(_tick(20))
    assert not marks.admit(_tick(15))
    assert marks.admit(_tick(15, sym="HPG"))
    assert marks.mark("FPT", DAY) == SeqMark(20, TS)


def test_marks_restart_every_vn_trading_day() -> None:
    marks = SeqHighWater()
    assert marks.admit(_tick(500))
    assert marks.admit(_tick(10, ts=TS + 86_400_000))


def test_ticks_without_seq_or_volume_bypass_the_mark() -> None:
    """Index snapshots repeat the cumulative volume while the index value moves."""
    marks = SeqHighWater()
    assert marks.admit(_tick(100))
    assert marks.admit(_tick(100, vol=0))
    assert marks.admit(_tick(None))
    assert marks.mark("FPT", DAY) == SeqMark(100, TS)


def test_initial_marks_drop_what_a_previous_process_published() -> None:
    marks = SeqHighWater({DAY: {"FPT": SeqMark(100, TS)}})
    assert not marks.admit(_tick(100))
    assert marks.admit(_tick(101))


def test_changed_marks_are_handed_out_once() -> None:
    marks = SeqHighWater()
    marks.admit(_tick(10))
    marks.admit(_tick(20))
    assert marks.take_changes() == {DAY: {"FPT": SeqMark(20, TS)}}
    assert marks.take_changes() == {}


@pytest.mark.redis
def test_marks_are_written_with_the_ticks_and_load_back(valkey: redis.Redis) -> None:
    bus = TickBus(valkey)
    bus.publish_ticks([_tick(20)], seq_marks={DAY: {"FPT": SeqMark(20, TS)}})
    assert valkey.xlen("md:ticks") == 1
    assert valkey.ttl(seq_key(DAY)) > 0
    assert load_seq_marks(valkey, DAY) == {"FPT": SeqMark(20, TS)}
    assert load_seq_marks(valkey, DAY + datetime.timedelta(days=1)) == {}

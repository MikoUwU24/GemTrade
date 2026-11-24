from gemtrade_data.contracts._generated import Side, Tick
from gemtrade_data.realtime.dedupe import Deduper


def _tick(ts: int = 1_000, px: int = 100, vol: int = 5, src: str = "a") -> Tick:
    return Tick(v=1, src=src, sym="HOSE:VNM", ts=ts, px=px, vol=vol, side=Side.B)


def test_other_source_repeating_key_within_window_is_seen() -> None:
    deduper = Deduper()
    assert deduper.seen(_tick(), "a", 0) is False
    assert deduper.seen(_tick(src="b"), "b", 10_000) is True


def test_same_source_identical_trades_are_both_new() -> None:
    deduper = Deduper()
    assert deduper.seen(_tick(), "a", 0) is False
    assert deduper.seen(_tick(), "a", 5) is False


def test_same_key_after_window_is_new() -> None:
    deduper = Deduper()
    assert deduper.seen(_tick(), "a", 0) is False
    assert deduper.seen(_tick(), "b", 10_001) is False


def test_any_differing_key_field_is_new() -> None:
    deduper = Deduper()
    assert deduper.seen(_tick(), "a", 0) is False
    assert deduper.seen(_tick(ts=1_001), "b", 1) is False
    assert deduper.seen(_tick(px=101), "b", 1) is False
    assert deduper.seen(_tick(vol=6), "b", 1) is False


def test_memory_is_bounded_by_window() -> None:
    deduper = Deduper()
    for index in range(1_000):
        deduper.seen(_tick(ts=index), "a", index * 100)
    assert len(deduper) <= 101

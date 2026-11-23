from hypothesis import given
from hypothesis import strategies as st

from gemtrade_data.contracts._generated import Side, Tick
from gemtrade_data.realtime.bar_builder import Bar1m, BarBuilder

MINUTE = 60_000
T0 = 1_795_000_020_000 - (1_795_000_020_000 % MINUTE)


def _tick(ts: int, px: int, vol: int = 10, sym: str = "FPT") -> Tick:
    return Tick(v=1, src="test", sym=sym, ts=ts, px=px, vol=vol, side=Side.B)


def test_ticks_in_one_minute_build_one_bar() -> None:
    builder = BarBuilder()
    builder.add(_tick(T0 + 1_000, 100, 5))
    builder.add(_tick(T0 + 2_000, 105, 7))
    updates = builder.add(_tick(T0 + 3_000, 98, 3))
    assert len(updates) == 1
    update = updates[0]
    assert update.sym == "FPT"
    assert update.bar == Bar1m(start_ms=T0, open=100, high=105, low=98, close=98, volume=15)
    assert not update.closed
    assert not update.revised


def test_tick_in_next_minute_closes_previous_bar_first() -> None:
    builder = BarBuilder()
    builder.add(_tick(T0 + 1_000, 100))
    updates = builder.add(_tick(T0 + MINUTE + 500, 101))
    assert [(u.bar.start_ms, u.closed) for u in updates] == [(T0, True), (T0 + MINUTE, False)]
    assert updates[1].bar.open == 101


def test_late_tick_within_window_revises_closed_bar() -> None:
    builder = BarBuilder(late_ms=5_000)
    builder.add(_tick(T0 + 1_000, 100, 10))
    builder.add(_tick(T0 + MINUTE + 4_000, 101))
    updates = builder.add(_tick(T0 + 50_000, 90, 4))
    assert len(updates) == 1
    assert updates[0].closed
    assert updates[0].revised
    assert updates[0].bar == Bar1m(start_ms=T0, open=100, high=100, low=90, close=90, volume=14)
    assert builder.late_dropped == 0


def test_tick_later_than_window_is_dropped_and_counted() -> None:
    builder = BarBuilder(late_ms=5_000)
    builder.add(_tick(T0 + 1_000, 100))
    builder.add(_tick(T0 + MINUTE + 6_000, 101))
    assert builder.add(_tick(T0 + 50_000, 90)) == []
    assert builder.late_dropped == 1


def test_close_due_closes_bar_once_clock_passes_minute_plus_grace() -> None:
    builder = BarBuilder(late_ms=5_000)
    builder.add(_tick(T0 + 1_000, 100))
    assert builder.close_due(T0 + MINUTE + 4_999) == []
    closed = builder.close_due(T0 + MINUTE + 5_000)
    assert [(u.sym, u.closed, u.revised) for u in closed] == [("FPT", True, False)]
    assert builder.close_due(T0 + MINUTE + 9_000) == []


def test_tick_for_bar_closed_by_clock_revises_it() -> None:
    builder = BarBuilder(late_ms=5_000)
    builder.add(_tick(T0 + 1_000, 100))
    builder.close_due(T0 + MINUTE + 5_000)
    updates = builder.add(_tick(T0 + 59_000, 103))
    assert [(u.closed, u.revised, u.bar.volume) for u in updates] == [(True, True, 20)]


def test_symbols_are_independent() -> None:
    builder = BarBuilder()
    builder.add(_tick(T0 + 1_000, 100, sym="FPT"))
    updates = builder.add(_tick(T0 + 2_000, 200, sym="VNM"))
    assert [(u.sym, u.bar.open, u.closed) for u in updates] == [("VNM", 200, False)]


def test_restored_open_bar_keeps_accumulating() -> None:
    builder = BarBuilder()
    builder.restore("FPT", Bar1m(T0, 100, 110, 90, 105, 50), closed=False)
    updates = builder.add(_tick(T0 + 30_000, 111, 5))
    assert updates[0].bar == Bar1m(T0, 100, 111, 90, 111, 55)


def test_close_all_closes_every_open_bar_of_given_symbols() -> None:
    builder = BarBuilder()
    builder.add(_tick(T0 + 1_000, 100, sym="FPT"))
    builder.add(_tick(T0 + 1_000, 200, sym="VNM"))
    updates = builder.close_symbols(["FPT"])
    assert [(u.sym, u.closed) for u in updates] == [("FPT", True)]


@given(
    st.lists(
        st.tuples(
            st.integers(min_value=0, max_value=MINUTE - 1),
            st.integers(min_value=1, max_value=10**9),
            st.integers(min_value=0, max_value=10**6),
        ),
        min_size=1,
        max_size=50,
    )
)
def test_any_same_minute_ticks_keep_ohlc_invariants(ticks: list[tuple[int, int, int]]) -> None:
    builder = BarBuilder()
    updates = [builder.add(_tick(T0 + offset, px, vol)) for offset, px, vol in ticks]
    bar = updates[-1][-1].bar
    assert bar.low <= bar.open <= bar.high
    assert bar.low <= bar.close <= bar.high
    assert bar.volume == sum(vol for _, _, vol in ticks)


def test_watermark_is_per_symbol() -> None:
    builder = BarBuilder(late_ms=5_000)
    builder.add(_tick(T0 + 10 * MINUTE, 100, sym="BINANCE:BTCUSDT"))
    updates = builder.add(_tick(T0 + 1_000, 200, sym="FPT"))
    assert [(u.sym, u.bar.start_ms, u.closed) for u in updates] == [("FPT", T0, False)]
    assert builder.late_dropped == 0

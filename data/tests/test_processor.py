import datetime
import itertools
import json
import logging
import time
from collections import Counter
from collections.abc import Iterator

import psycopg
import pytest
import redis

from gemtrade_data.contracts._generated import Quote, SessionEvent, Side, Tick
from gemtrade_data.db.repo import upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.marketdata.bus import TickBus
from gemtrade_data.marketdata.clock import ReplayClock
from gemtrade_data.realtime.processor import (
    BARS_STREAM,
    GROUP,
    SESSIONS_KEY,
    PgProcessorStore,
    Processor,
    ProcessorDeps,
    ProcessorOptions,
)

pytestmark = [pytest.mark.redis, pytest.mark.db]

MINUTE = 60_000
PUBLISH_INTERVAL_MS = 250  # processor default (AT-S4-10: p95 ≤ 1.5 s behind the gateway's 1 Hz)
# 2026-11-24 09:15:00 VN (02:15 UTC)
T0 = int(datetime.datetime(2026, 11, 24, 2, 15, tzinfo=datetime.UTC).timestamp() * 1000)
TRADING_DATE = datetime.date(2026, 11, 24)
FPT_REF = 124100
VNINDEX_REF = 125000
CONSUMER = "processor-test"
SESSION_APPLY_TIMEOUT_S = 5.0


def _seed(conn: psycopg.Connection) -> None:
    upsert_instruments(
        conn,
        [
            InstrumentInfo("FPT", "HOSE", "FPT", "stock", 0),
            InstrumentInfo("VNINDEX", "INDEX", "VN-Index", "index", 2),
            InstrumentInfo("NEW", "HOSE", "New listing", "stock", 0),
        ],
    )
    upsert_daily_bars(
        conn,
        [
            _daily("FPT", TRADING_DATE - datetime.timedelta(days=3), 120000),
            _daily("FPT", TRADING_DATE - datetime.timedelta(days=1), FPT_REF),
            _daily("FPT", TRADING_DATE, 999999),
            _daily("VNINDEX", TRADING_DATE - datetime.timedelta(days=1), VNINDEX_REF),
        ],
    )
    conn.commit()


def _daily(symbol: str, day: datetime.date, close: int) -> DailyBar:
    return DailyBar(symbol, day, close, close, close, close, 1000, "test")


def _tick(sym: str, ts: int, px: int, vol: int = 10) -> Tick:
    return Tick(v=1, src="replay", sym=sym, ts=ts, px=px, vol=vol, side=Side.B)


def _two_minutes() -> list[Tick]:
    """FPT every 250 ms and VNINDEX every second, over minutes 0 and 1.

    At a shared timestamp FPT comes first, so the replay clock always equals the newest FPT
    tick: a q:FPT payload's `ts` is then the replay time it was published at.
    """
    ticks: list[Tick] = []
    for offset in range(0, 2 * MINUTE, 250):
        ticks.append(_tick("FPT", T0 + offset, 124000 + (offset // 250) % 7 * 100, 10))
        if offset % 1000 == 0:
            ticks.append(_tick("VNINDEX", T0 + offset, 125000 + offset // 1000, 1))
    return ticks


def _max_per_window(quotes: list[Quote], window_ms: int) -> int:
    return max(Counter(quote.ts // window_ms for quote in quotes).values())


def _max_per_second(quotes: list[Quote]) -> int:
    return _max_per_window(quotes, 1000)


@pytest.fixture
def store(db_conn: psycopg.Connection) -> PgProcessorStore:
    _seed(db_conn)
    return PgProcessorStore(lambda: db_conn)


def _processor(
    valkey: redis.Redis, store: PgProcessorStore, clock: ReplayClock, batch_size: int = 1
) -> Processor:
    seconds = itertools.count()
    deps = ProcessorDeps(valkey, store, clock, monotonic=lambda: float(next(seconds)))
    options = ProcessorOptions(consumer=CONSUMER, batch_size=batch_size, block_ms=None)
    processor = Processor(deps, options)
    processor.start()
    return processor


def _run_until_idle(processor: Processor) -> None:
    while processor.step():
        pass


def _publish(valkey: redis.Redis, ticks: list[Tick]) -> None:
    bus = TickBus(valkey, approximate=False)
    for tick in ticks:
        bus.publish_tick(tick)


def _apply_session(processor: Processor, valkey: redis.Redis, market: str, phase: str) -> None:
    """Publish a sys:session event and step until the processor has applied it.

    The processor drains pub/sub with a zero timeout, so a single step() can run before the
    message reaches its socket (seen on CI); stepping until proc:sessions holds the phase
    makes the hand-off deterministic.
    """
    event = SessionEvent.model_validate(
        {"v": 1, "kind": "session", "market": market, "phase": phase, "ts": T0 + 1}
    )
    valkey.publish("sys:session", event.model_dump_json())
    deadline = time.monotonic() + SESSION_APPLY_TIMEOUT_S
    while valkey.hget(SESSIONS_KEY, market) != phase:
        assert time.monotonic() < deadline, f"processor never applied {market} {phase}"
        processor.step()


def _drain(pubsub: redis.client.PubSub) -> Iterator[tuple[str, str]]:
    while (message := pubsub.get_message(timeout=0.2)) is not None:
        if message["type"] == "message":
            yield message["channel"], message["data"]


def _quote(valkey: redis.Redis, sym: str) -> Quote:
    return Quote.model_validate_json(str(valkey.hget(f"quote:{sym}", "json")))


def _pending(valkey: redis.Redis) -> int:
    return int(valkey.xpending("md:ticks", GROUP)["pending"])


def _bar_rows(conn: psycopg.Connection, sym: str) -> list[tuple[datetime.datetime, int]]:
    return conn.execute(
        "SELECT ts, volume FROM ohlcv_1m WHERE symbol = %s ORDER BY ts", (sym,)
    ).fetchall()


def test_replay_builds_quotes_bars_and_coalesced_publishes(
    valkey: redis.Redis, store: PgProcessorStore, db_conn: psycopg.Connection
) -> None:
    clock = ReplayClock()
    processor = _processor(valkey, store, clock)
    listener = valkey.pubsub()
    listener.subscribe("q:FPT", "idx:VNINDEX", "bar:FPT:1m")
    ticks = _two_minutes()
    _publish(valkey, ticks)

    _run_until_idle(processor)
    # Drained before the clock jumps: the jump releases the last pending quote, whose ts
    # trails the publish time and would blur the per-second buckets below.
    during_replay = list(_drain(listener))
    clock.advance_to(T0 + 2 * MINUTE + 5_000)
    processor.step()
    processor.step()  # one more round so the ohlcv_1m flush runs after the close
    messages = during_replay + list(_drain(listener))
    listener.close()

    fpt_ticks = [t for t in ticks if t.sym == "FPT"]
    quote = _quote(valkey, "FPT")
    assert quote.px == fpt_ticks[-1].px
    assert quote.vol == sum(t.vol for t in fpt_ticks)
    assert (quote.ref, quote.ceil, quote.floor) == (FPT_REF, 132787, 115413)
    assert quote.chg == quote.px - FPT_REF

    rows = _bar_rows(db_conn, "FPT")
    assert len(rows) == 2
    assert sum(volume for _, volume in rows) == quote.vol
    assert _bar_rows(db_conn, "VNINDEX") != []
    assert valkey.xlen(BARS_STREAM) >= 4

    channels = [channel for channel, _ in messages]
    assert "idx:VNINDEX" in channels
    assert "q:VNINDEX" not in channels
    fpt_quotes = [Quote.model_validate_json(d) for ch, d in during_replay if ch == "q:FPT"]
    index_quotes = [Quote.model_validate_json(d) for ch, d in during_replay if ch == "idx:VNINDEX"]
    # Coalesced to one message per 250 ms per channel: FPT ticks every 250 ms, so it publishes
    # 4 times per replay second (not 1), never twice in one 250 ms window; VNINDEX ticks 1/s.
    assert _max_per_window(fpt_quotes, PUBLISH_INTERVAL_MS) == 1
    assert _max_per_second(fpt_quotes) == 1000 // PUBLISH_INTERVAL_MS
    assert _max_per_second(index_quotes) == 1
    assert len(fpt_quotes) >= 2 * MINUTE // PUBLISH_INTERVAL_MS - 2
    closed_bars = [json.loads(d) for ch, d in messages if ch == "bar:FPT:1m"]
    assert sum(1 for event in closed_bars if event["closed"]) == 2
    assert _pending(valkey) == 0
    processor.close()


def test_restart_mid_minute_neither_loses_nor_double_counts_volume(
    valkey: redis.Redis, store: PgProcessorStore, db_conn: psycopg.Connection
) -> None:
    ticks = [_tick("FPT", T0 + i * 1_000, 124000 + i, vol=i + 1) for i in range(30)]
    clock = ReplayClock()
    first = _processor(valkey, store, clock, batch_size=5)
    _publish(valkey, ticks)
    first.step()
    first.step()
    # The crashed run had read the next 5 entries but never acked them.
    valkey.xreadgroup(GROUP, CONSUMER, {"md:ticks": ">"}, count=5)
    first.close()
    assert _pending(valkey) == 5

    restarted_clock = ReplayClock()
    second = _processor(valkey, store, restarted_clock, batch_size=5)
    _run_until_idle(second)
    restarted_clock.advance_to(T0 + MINUTE + 5_000)
    second.step()
    second.step()
    second.close()

    total = sum(t.vol for t in ticks)
    assert _quote(valkey, "FPT").vol == total
    assert [volume for _, volume in _bar_rows(db_conn, "FPT")] == [total]
    assert _pending(valkey) == 0


def test_entries_already_applied_before_a_crash_are_not_counted_twice(
    valkey: redis.Redis, store: PgProcessorStore
) -> None:
    ticks = [_tick("FPT", T0 + i * 1_000, 124000, vol=1) for i in range(6)]
    first = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, ticks)
    _run_until_idle(first)
    first.close()
    # Simulate a partial MULTI failure: state was written but the entries came back pending.
    entry_ids = [entry_id for entry_id, _ in valkey.xrange("md:ticks")]
    valkey.xgroup_destroy("md:ticks", GROUP)
    valkey.xgroup_create("md:ticks", GROUP, id="0")
    valkey.xreadgroup(GROUP, CONSUMER, {"md:ticks": ">"}, count=len(entry_ids))

    second = _processor(valkey, store, ReplayClock(), batch_size=10)
    _run_until_idle(second)
    second.close()

    assert _quote(valkey, "FPT").vol == 6
    assert _pending(valkey) == 0


def test_unknown_symbol_is_logged_once_acked_and_skipped(
    valkey: redis.Redis, store: PgProcessorStore, caplog: pytest.LogCaptureFixture
) -> None:
    processor = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, [_tick("XYZ", T0, 100), _tick("XYZ", T0 + 1, 101)])
    with caplog.at_level(logging.WARNING):
        _run_until_idle(processor)
    processor.close()

    assert not valkey.exists("quote:XYZ")
    assert sum("XYZ" in record.getMessage() for record in caplog.records) == 1
    assert _pending(valkey) == 0


def test_symbol_without_reference_still_gets_a_quote(
    valkey: redis.Redis, store: PgProcessorStore
) -> None:
    processor = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, [_tick("NEW", T0, 15000, 100)])
    _run_until_idle(processor)
    processor.close()

    quote = _quote(valkey, "NEW")
    assert (quote.ref, quote.ceil, quote.floor, quote.chg, quote.chgPct) == (0, 0, 0, 0, 0.0)
    assert quote.px == 15000


def test_session_phase_and_crypto_continuous(valkey: redis.Redis, store: PgProcessorStore) -> None:
    processor = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, [_tick("FPT", T0, 124000)])
    _run_until_idle(processor)
    assert _quote(valkey, "FPT").session.value == "CLOSED"

    _apply_session(processor, valkey, "HOSE", "CONT")
    _publish(valkey, [_tick("FPT", T0 + 1_000, 124100), _tick("BINANCE:BTCUSDT", T0, 10**12)])
    _run_until_idle(processor)
    processor.close()

    assert _quote(valkey, "FPT").session.value == "CONT"
    assert _quote(valkey, "BINANCE:BTCUSDT").session.value == "CONT"


def test_failed_upsert_keeps_closed_bars_for_the_next_flush(
    valkey: redis.Redis, store: PgProcessorStore, db_conn: psycopg.Connection
) -> None:
    class FlakyStore:
        def __init__(self) -> None:
            self.failures = 1

        def load_instruments(self):  # type: ignore[no-untyped-def]
            return store.load_instruments()

        def load_price_limits(self, trading_date, instruments):  # type: ignore[no-untyped-def]
            return store.load_price_limits(trading_date, instruments)

        def upsert_bars(self, rows):  # type: ignore[no-untyped-def]
            if self.failures:
                self.failures -= 1
                raise psycopg.OperationalError("database is down")
            store.upsert_bars(rows)

    clock = ReplayClock()
    seconds = itertools.count()
    deps = ProcessorDeps(valkey, FlakyStore(), clock, monotonic=lambda: float(next(seconds)))
    processor = Processor(deps, ProcessorOptions(consumer=CONSUMER, block_ms=None))
    processor.start()
    _publish(valkey, [_tick("FPT", T0, 124000), _tick("FPT", T0 + MINUTE, 124100)])
    processor.step()  # closes minute 0; the flush fails
    assert _bar_rows(db_conn, "FPT") == []
    processor.step()
    processor.close()

    assert len(_bar_rows(db_conn, "FPT")) == 1
    assert valkey.hlen("proc:ohlcv_1m:pending") == 0


def _seed_day_two(conn: psycopg.Connection) -> None:
    upsert_instruments(conn, [InstrumentInfo("VNM", "HOSE", "Vinamilk", "stock", 0)])
    upsert_daily_bars(
        conn,
        [
            _daily("VNM", TRADING_DATE - datetime.timedelta(days=1), 60000),
            _daily("VNM", TRADING_DATE, 61000),
            _daily("FPT", TRADING_DATE, 125000),
        ],
    )
    conn.commit()


def test_day_rollover_seeds_untraded_symbols_from_the_new_reference(
    valkey: redis.Redis, store: PgProcessorStore, db_conn: psycopg.Connection
) -> None:
    _seed_day_two(db_conn)
    day_two = T0 + 86_400_000
    processor = _processor(valkey, store, ReplayClock(), batch_size=10)
    listener = valkey.pubsub()
    listener.subscribe("q:VNM")
    _publish(valkey, [_tick("FPT", T0, 124000), _tick("VNM", T0, 60500, 7)])
    _run_until_idle(processor)
    _publish(valkey, [_tick("FPT", day_two, 125500, 3)])
    _run_until_idle(processor)
    processor.close()

    vnm = _quote(valkey, "VNM")
    assert (vnm.px, vnm.ref, vnm.ceil, vnm.floor) == (61000, 61000, 65270, 56730)
    assert (vnm.open, vnm.high, vnm.low, vnm.vol, vnm.chg, vnm.chgPct) == (0, 0, 0, 0, 0, 0.0)
    assert valkey.hget("quote:VNM", "last_id")  # restart dedupe state survives the seed
    published = [json.loads(data)["vol"] for ch, data in _drain(listener) if ch == "q:VNM"]
    listener.close()
    assert 0 not in published  # seeds are snapshot-only
    assert _quote(valkey, "FPT").vol == 3


def test_restart_keeps_todays_traded_quote_and_seeds_the_rest(
    valkey: redis.Redis, store: PgProcessorStore, db_conn: psycopg.Connection
) -> None:
    _seed_day_two(db_conn)
    first = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, [_tick("FPT", T0, 124000, 5)])
    _run_until_idle(first)
    first.close()

    second = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, [_tick("VNINDEX", T0 + 1_000, 125100, 1)])
    _run_until_idle(second)
    assert _quote(valkey, "FPT").vol == 5
    assert _quote(valkey, "VNM").px == 60000
    _publish(valkey, [_tick("FPT", T0 + 2_000, 124100, 2)])
    _run_until_idle(second)
    second.close()

    fpt = _quote(valkey, "FPT")
    assert (fpt.vol, fpt.open, fpt.low) == (7, 124000, 124000)


def test_session_change_rewrites_quotes_of_that_market_without_publishing(
    valkey: redis.Redis, store: PgProcessorStore
) -> None:
    processor = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, [_tick("FPT", T0, 124000), _tick("BINANCE:BTCUSDT", T0, 10**12)])
    _run_until_idle(processor)
    listener = valkey.pubsub()
    listener.subscribe("q:FPT")
    _apply_session(processor, valkey, "HOSE", "ATC")
    processor.close()

    assert _quote(valkey, "FPT").session.value == "ATC"
    assert _quote(valkey, "FPT").vol == 10
    assert _quote(valkey, "NEW").session.value == "ATC"
    assert _quote(valkey, "BINANCE:BTCUSDT").session.value == "CONT"
    assert [ch for ch, _ in _drain(listener) if ch == "q:FPT"] == []
    listener.close()


def test_futures_follow_the_derivatives_session_not_hnx_stocks(
    valkey: redis.Redis, store: PgProcessorStore, db_conn: psycopg.Connection
) -> None:
    upsert_instruments(db_conn, [InstrumentInfo("41I1GC000", "HNX", "VN30F", "future", 1)])
    db_conn.commit()
    processor = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, [_tick("41I1GC000", T0, 17_750)])
    _run_until_idle(processor)
    for market, phase in (("HNX", "CONT"), ("DERIVATIVES", "ATC")):
        _apply_session(processor, valkey, market, phase)
    processor.close()
    assert _quote(valkey, "41I1GC000").session.value == "ATC"


def _seed_warrant(conn: psycopg.Connection, *, with_reference: bool) -> None:
    upsert_instruments(conn, [InstrumentInfo("CVPB2630", "HOSE", "CW VPB", "cw", 0)])
    if with_reference:
        _insert_reference(conn, "CVPB2630", (340, 920, 10))
    conn.commit()


def _insert_reference(conn: psycopg.Connection, sym: str, limits: tuple[int, int, int]) -> None:
    conn.execute(
        "INSERT INTO reference_prices (symbol, trading_date, ref, ceil, floor, source)"
        " VALUES (%s, %s, %s, %s, %s, 'test')",
        (sym, TRADING_DATE, *limits),
    )


def test_cw_quote_takes_ref_ceil_floor_from_reference_prices(
    valkey: redis.Redis, store: PgProcessorStore, db_conn: psycopg.Connection
) -> None:
    """I1: CW have no daily bars and their band follows the underlying (not a flat 7%)."""
    _seed_warrant(db_conn, with_reference=True)
    processor = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, [_tick("CVPB2630", T0, 360, 100)])
    _run_until_idle(processor)
    processor.close()

    quote = _quote(valkey, "CVPB2630")
    assert (quote.ref, quote.ceil, quote.floor, quote.chg) == (340, 920, 10, 20)
    assert _quote(valkey, "FPT").ref == FPT_REF  # no row: yesterday's close is the fallback


def test_reference_rows_seeded_after_the_day_started_are_picked_up(
    valkey: redis.Redis, store: PgProcessorStore, db_conn: psycopg.Connection
) -> None:
    _seed_warrant(db_conn, with_reference=False)
    seconds = itertools.count(step=100)
    deps = ProcessorDeps(valkey, store, ReplayClock(), monotonic=lambda: float(next(seconds)))
    options = ProcessorOptions(consumer=CONSUMER, batch_size=10, block_ms=None)
    processor = Processor(deps, options)
    processor.start()
    _publish(valkey, [_tick("FPT", T0, 124000)])
    _run_until_idle(processor)
    assert _quote(valkey, "CVPB2630").ref == 0
    _insert_reference(db_conn, "CVPB2630", (340, 920, 10))
    db_conn.commit()
    for _ in range(5):
        processor.step()
    processor.close()

    seeded = _quote(valkey, "CVPB2630")
    assert (seeded.px, seeded.ref, seeded.ceil, seeded.floor) == (340, 340, 920, 10)


def test_start_restores_phases_from_the_ingestor_state(
    valkey: redis.Redis, store: PgProcessorStore
) -> None:
    """I3: a processor (re)started mid-session gets the phase the ingestor last published."""
    valkey.hset("sys:state", "phase:HOSE", json.dumps({"phase": "CONT", "ts": T0}))
    processor = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, [_tick("FPT", T0, 124000)])
    _run_until_idle(processor)
    processor.close()

    assert _quote(valkey, "FPT").session.value == "CONT"


class WallClock:
    """A live clock the test moves by hand (no advance_to: not driven by ticks)."""

    def __init__(self, ts_ms: int) -> None:
        self.ts_ms = ts_ms

    def now(self) -> datetime.datetime:
        return datetime.datetime.fromtimestamp(self.ts_ms / 1000, tz=datetime.UTC)

    def trading_date(self) -> datetime.date:
        return (self.now() + datetime.timedelta(hours=7)).date()


def test_new_day_is_seeded_by_the_clock_before_any_tick(
    valkey: redis.Redis, store: PgProcessorStore, db_conn: psycopg.Connection
) -> None:
    """M1: before the open the board must show today's reference, not yesterday's quote."""
    _seed_day_two(db_conn)
    clock = WallClock(T0)
    seconds = itertools.count()
    deps = ProcessorDeps(valkey, store, clock, monotonic=lambda: float(next(seconds)))
    processor = Processor(deps, ProcessorOptions(consumer=CONSUMER, block_ms=None))
    processor.start()
    _publish(valkey, [_tick("VNM", T0, 60500, 7)])
    _run_until_idle(processor)
    assert _quote(valkey, "VNM").vol == 7
    clock.ts_ms = T0 + 86_400_000 - 2 * 3_600_000  # next day, 07:15 VN, no tick yet
    processor.step()
    processor.close()

    vnm = _quote(valkey, "VNM")
    assert (vnm.px, vnm.ref, vnm.vol) == (61000, 61000, 0)


def test_failed_limits_reload_is_logged_and_retried_next_interval(
    valkey: redis.Redis,
    store: PgProcessorStore,
    db_conn: psycopg.Connection,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _seed_warrant(db_conn, with_reference=False)

    class FlakyLimits:
        def __init__(self) -> None:
            self.calls = 0

        def load_instruments(self):  # type: ignore[no-untyped-def]
            return store.load_instruments()

        def load_price_limits(self, trading_date, instruments):  # type: ignore[no-untyped-def]
            self.calls += 1
            if self.calls == 2:
                raise psycopg.OperationalError("database is down")
            return store.load_price_limits(trading_date, instruments)

        def upsert_bars(self, rows):  # type: ignore[no-untyped-def]
            store.upsert_bars(rows)

    flaky = FlakyLimits()
    seconds = itertools.count(step=100)
    deps = ProcessorDeps(valkey, flaky, ReplayClock(), monotonic=lambda: float(next(seconds)))
    processor = Processor(deps, ProcessorOptions(consumer=CONSUMER, batch_size=10, block_ms=None))
    processor.start()
    _publish(valkey, [_tick("FPT", T0, 124000)])
    _run_until_idle(processor)
    _insert_reference(db_conn, "CVPB2630", (340, 920, 10))
    db_conn.commit()
    with caplog.at_level(logging.ERROR):
        for _ in range(8):
            processor.step()  # the failing reload must not escape step()
    processor.close()

    assert any("reference prices" in record.getMessage() for record in caplog.records)
    assert flaky.calls >= 3
    assert _quote(valkey, "CVPB2630").ref == 340


def test_start_ignores_corrupt_restored_quote_and_bar_and_logs_warning(
    valkey: redis.Redis, store: PgProcessorStore, caplog: pytest.LogCaptureFixture
) -> None:
    valkey.hset("quote:FPT", "json", "not-valid-json")
    valkey.hset(
        "bar1m:FPT",
        "json",
        json.dumps({"v": 1, "sym": "FPT", "tf": "1m", "b": [T0, 1, 2, 1, 2, 10], "closed": False}),
    )
    with caplog.at_level(logging.WARNING):
        processor = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, [_tick("FPT", T0, 124000, vol=5)])
    _run_until_idle(processor)
    processor.close()

    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert any("quote:FPT" in msg for msg in warnings)
    assert any("bar1m:FPT" in msg for msg in warnings)
    assert _quote(valkey, "FPT").px == 124000
    assert _quote(valkey, "FPT").vol == 5


def test_replay_rewind_after_restart_still_publishes_quotes_and_updates_bars(
    valkey: redis.Redis, store: PgProcessorStore
) -> None:
    later = T0 + 3_600_000
    first = _processor(valkey, store, ReplayClock(), batch_size=10)
    _publish(valkey, [_tick("FPT", later, 130000, vol=50)])
    _run_until_idle(first)
    first.close()

    restarted_clock = ReplayClock()
    restarted_clock.advance_to(later)
    second = _processor(valkey, store, restarted_clock, batch_size=1)
    listener = valkey.pubsub()
    listener.subscribe("q:FPT")
    _publish(
        valkey,
        [
            _tick("FPT", T0, 124000, vol=10),
            _tick("FPT", T0 + 1_000, 124100, vol=10),
            _tick("FPT", T0 + 2_000, 124200, vol=10),
            _tick("FPT", T0 + 3_000, 124300, vol=10),
        ],
    )
    _run_until_idle(second)
    published = [Quote.model_validate_json(d) for ch, d in _drain(listener) if ch == "q:FPT"]
    listener.close()
    second.close()

    assert len(published) >= 3
    quote = _quote(valkey, "FPT")
    assert quote.px == 124300
    assert quote.ts == T0 + 3_000
    assert quote.vol == 40
    bar = json.loads(str(valkey.hget("bar1m:FPT", "json")))
    assert bar["b"][0] == T0 - (T0 % MINUTE)


def test_live_late_tick_does_not_reset_the_days_quote(
    valkey: redis.Redis, store: PgProcessorStore
) -> None:
    """A tick > REPLAY_REWIND_MS behind the latest quote is only a rewind under replay."""
    seconds = itertools.count()
    deps = ProcessorDeps(
        valkey, store, WallClock(T0 + 3_600_000), monotonic=lambda: float(next(seconds))
    )
    processor = Processor(deps, ProcessorOptions(consumer=CONSUMER, batch_size=10, block_ms=None))
    processor.start()
    _publish(valkey, [_tick("FPT", T0 + 3_600_000, 130000, vol=50)])
    _run_until_idle(processor)
    _publish(valkey, [_tick("FPT", T0, 124000, vol=10)])
    _run_until_idle(processor)
    processor.close()

    assert _quote(valkey, "FPT").vol >= 50

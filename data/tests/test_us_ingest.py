from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import psycopg
import pytest
import redis

from gemtrade_data import cli
from gemtrade_data.contracts._generated import SourceSwitchEvent
from gemtrade_data.international.delayed_poller import PollOutcome
from gemtrade_data.international.freshness import Freshness, MarketStatus, SessionWindow
from gemtrade_data.international.us_ingest import (
    load_us_baskets,
    resolve_us_realtime_mode,
    run_us_ingest,
)
from gemtrade_data.marketdata.bus import (
    SYS_CHANNEL,
    SYS_STATE_KEY,
    US_SYS_CHANNEL,
    US_SYS_STATE_KEY,
    MarketSysBus,
    TickBus,
)

ET = ZoneInfo("America/New_York")


def _session_2030_01_02(_market: str, moment: datetime) -> SessionWindow | None:
    utc = moment.astimezone(UTC)
    opens = datetime(2030, 1, 2, 9, 30, tzinfo=ET).astimezone(UTC)
    closes = datetime(2030, 1, 2, 16, 0, tzinfo=ET).astimezone(UTC)
    if opens <= utc < closes:
        return SessionWindow(opens_at=opens, closes_at=closes)
    return None


class FakeClock:
    def __init__(self, start: datetime) -> None:
        self.current = start.astimezone(UTC)

    def now(self) -> datetime:
        return self.current

    async def sleep(self, seconds: float) -> None:
        self.current += timedelta(seconds=seconds)


def test_us_ingest_polls_delayed_at_1_16_31_46_and_fx_every_15m_in_session() -> None:
    # Wednesday 2030-01-02 10:00..10:59 ET (inside session)
    clock = FakeClock(datetime(2030, 1, 2, 10, 0, tzinfo=ET))
    delayed_calls: list[tuple[datetime, list[str]]] = []
    fx_calls: list[datetime] = []

    async def fake_poll_delayed(now: datetime, symbols: Sequence[str]) -> PollOutcome:
        delayed_calls.append((now.astimezone(ET), list(symbols)))
        return PollOutcome("success", len(symbols), 0, 0, len(symbols), 0, "open")

    async def fake_poll_fx(now: datetime) -> None:
        fx_calls.append(now.astimezone(ET))

    class _NoopFreshness:
        def market_status(self, _market: str, _now: datetime) -> MarketStatus:
            return "open"

        def has_recent_ok(self, _market: str, _now: datetime, _opens_at: datetime) -> bool:
            return True

    class _NoopBus:
        def publish_sys(self, _msg: object) -> int:
            return 0

    class _FakeValkey:
        def get(self, _key: str) -> None:
            return None

        def set(self, _key: str, _val: str) -> None:
            return None

    asyncio.run(
        run_us_ingest(
            clock=clock.now,
            sleep=clock.sleep,
            poll_delayed=fake_poll_delayed,
            poll_fx=fake_poll_fx,
            session_lookup=_session_2030_01_02,
            freshness=_NoopFreshness(),  # type: ignore[arg-type]
            bus=_NoopBus(),  # type: ignore[arg-type]
            valkey=_FakeValkey(),  # type: ignore[arg-type]
            delayed_symbols=["ABT.US", "ACN.US"],
            realtime_symbols=["AAPL.US"],
            max_ticks=60,
        )
    )

    assert [dt.minute for dt, _ in delayed_calls] == [1, 16, 31, 46]
    assert all(syms == ["AAPL.US", "ABT.US", "ACN.US"] for _, syms in delayed_calls)
    assert [dt.minute for dt in fx_calls] == [0, 15, 30, 45]


def test_us_ingest_keeps_delayed_polls_until_cutoff_passes_close() -> None:
    """C1: 16:01 and 16:16 ET deliver the 15:30 and 15:45 bars; 16:31 is past close + 30 min."""
    clock = FakeClock(datetime(2030, 1, 2, 15, 40, tzinfo=ET))
    delayed_calls: list[datetime] = []

    async def fake_poll_delayed(now: datetime, symbols: Sequence[str]) -> PollOutcome:
        delayed_calls.append(now.astimezone(ET))
        return PollOutcome("success", len(symbols), 0, 0, len(symbols), 0, "closed")

    async def fake_poll_fx(_now: datetime) -> None:
        return None

    class _ClosedFreshness:
        def market_status(self, _market: str, _now: datetime) -> MarketStatus:
            return "closed"

        def has_recent_ok(self, _market: str, _now: datetime, _opens_at: datetime) -> bool:
            return True

    class _NoopBus:
        def publish_sys(self, _msg: object) -> int:
            return 0

    class _FakeValkey:
        def get(self, _key: str) -> None:
            return None

        def set(self, _key: str, _val: str) -> None:
            return None

    asyncio.run(
        run_us_ingest(
            clock=clock.now,
            sleep=clock.sleep,
            poll_delayed=fake_poll_delayed,
            poll_fx=fake_poll_fx,
            session_lookup=_session_2030_01_02,
            freshness=_ClosedFreshness(),  # type: ignore[arg-type]
            bus=_NoopBus(),  # type: ignore[arg-type]
            valkey=_FakeValkey(),  # type: ignore[arg-type]
            delayed_symbols=["ABT.US"],
            max_ticks=60,
        )
    )

    assert [(dt.hour, dt.minute) for dt in delayed_calls] == [(15, 46), (16, 1), (16, 16)]


def test_us_ingest_idle_outside_session_and_fx_skips_weekend() -> None:
    # Weekday pre-open (Wednesday 08:00..08:59 ET): FX polls, delayed is idle.
    weekday_clock = FakeClock(datetime(2030, 1, 2, 8, 0, tzinfo=ET))
    delayed_calls: list[datetime] = []
    fx_calls: list[datetime] = []

    async def fake_poll_delayed(now: datetime, _symbols: Sequence[str]) -> PollOutcome:
        delayed_calls.append(now)
        return PollOutcome("closed", 0, 0, 0, 0, 0, "closed")

    async def fake_poll_fx(now: datetime) -> None:
        fx_calls.append(now)

    class _ClosedFreshness:
        def market_status(self, _market: str, _now: datetime) -> MarketStatus:
            return "closed"

        def has_recent_ok(self, _market: str, _now: datetime, _opens_at: datetime) -> bool:
            return False

    class _NoopBus:
        def publish_sys(self, _msg: object) -> int:
            return 0

    class _FakeValkey:
        def get(self, _key: str) -> None:
            return None

        def set(self, _key: str, _val: str) -> None:
            return None

    asyncio.run(
        run_us_ingest(
            clock=weekday_clock.now,
            sleep=weekday_clock.sleep,
            poll_delayed=fake_poll_delayed,
            poll_fx=fake_poll_fx,
            session_lookup=_session_2030_01_02,
            freshness=_ClosedFreshness(),  # type: ignore[arg-type]
            bus=_NoopBus(),  # type: ignore[arg-type]
            valkey=_FakeValkey(),  # type: ignore[arg-type]
            delayed_symbols=["ABT.US"],
            max_ticks=60,
        )
    )
    assert delayed_calls == []
    assert len(fx_calls) == 4

    # Saturday 2030-01-05: neither delayed nor FX runs.
    weekend_clock = FakeClock(datetime(2030, 1, 5, 10, 0, tzinfo=ET))
    fx_calls.clear()
    asyncio.run(
        run_us_ingest(
            clock=weekend_clock.now,
            sleep=weekend_clock.sleep,
            poll_delayed=fake_poll_delayed,
            poll_fx=fake_poll_fx,
            session_lookup=_session_2030_01_02,
            freshness=_ClosedFreshness(),  # type: ignore[arg-type]
            bus=_NoopBus(),  # type: ignore[arg-type]
            valkey=_FakeValkey(),  # type: ignore[arg-type]
            delayed_symbols=["ABT.US"],
            max_ticks=60,
        )
    )
    assert delayed_calls == []
    assert fx_calls == []


@pytest.mark.redis
def test_us_ingest_degraded_transition_and_recovery_backfills_before_clearing(
    valkey_us: redis.Redis,
) -> None:
    clock = FakeClock(datetime(2030, 1, 2, 10, 0, tzinfo=ET))
    freshness = Freshness(valkey_us, session_window=_session_2030_01_02)
    freshness.mark_success("AAPL.US", "delayed", datetime(2030, 1, 2, 10, 0, tzinfo=ET))
    bus = MarketSysBus(valkey_us, "us")
    # The VN ingestor's state: a US switch must never overwrite it (R8, I2).
    valkey_us.hset(SYS_STATE_KEY, mapping={"source": "dnse", "source_ts": 1})

    pubsub = valkey_us.pubsub()
    pubsub.subscribe(US_SYS_CHANNEL)
    pubsub.get_message(timeout=2)
    vn_pubsub = valkey_us.pubsub()
    vn_pubsub.subscribe(SYS_CHANNEL)
    vn_pubsub.get_message(timeout=2)

    backfill_status_at_call: list[str | None] = []
    outage_active = True

    async def fake_poll_delayed(now: datetime, symbols: Sequence[str]) -> PollOutcome:
        if outage_active:
            for sym in symbols:
                freshness.mark_failure(sym)
            m_status = freshness.market_status("us", now)
            return PollOutcome("failed", len(symbols), 0, 0, 0, len(symbols), m_status)
        # Recovery: must be called BEFORE market:us:status is cleared from 'degraded'!
        backfill_status_at_call.append(valkey_us.get("market:us:status"))
        for sym in symbols:
            freshness.mark_success(sym, "delayed", now, at=now)
        m_status = freshness.market_status("us", now)
        return PollOutcome("success", len(symbols), 2, 2, len(symbols), 0, m_status)

    async def fake_poll_fx(_now: datetime) -> None:
        return None

    async def scenario_sleep(seconds: float) -> None:
        nonlocal outage_active
        await clock.sleep(seconds)
        # At 10:35 ET (after degraded transition at 10:30), source recovers mid-interval!
        if clock.now() >= datetime(2030, 1, 2, 10, 35, tzinfo=ET) and outage_active:
            outage_active = False
            freshness.mark_success("AAPL.US", "realtime", clock.now(), at=clock.now())

    asyncio.run(
        run_us_ingest(
            clock=clock.now,
            sleep=scenario_sleep,
            poll_delayed=fake_poll_delayed,
            poll_fx=fake_poll_fx,
            session_lookup=_session_2030_01_02,
            freshness=freshness,
            bus=bus,
            valkey=valkey_us,
            delayed_symbols=["ABT.US"],
            realtime_symbols=["AAPL.US"],
            max_ticks=40,
        )
    )

    events: list[SourceSwitchEvent] = []
    for _ in range(10):
        msg = pubsub.get_message(timeout=0.1)
        if msg and msg.get("type") == "message":
            events.append(SourceSwitchEvent.model_validate_json(msg["data"]))

    assert len(events) == 2
    assert events[0].from_ == "alpaca"
    assert events[0].to == "degraded"
    assert events[0].ts == int(datetime(2030, 1, 2, 10, 30, tzinfo=ET).timestamp() * 1000)

    assert backfill_status_at_call[0] == "degraded"
    assert events[1].from_ == "degraded"
    assert events[1].to == "alpaca"
    assert valkey_us.get("market:us:status") == "open"
    assert valkey_us.hget(US_SYS_STATE_KEY, "source") == "alpaca"
    assert valkey_us.hgetall(SYS_STATE_KEY) == {"source": "dnse", "source_ts": "1"}
    assert vn_pubsub.get_message(timeout=0.1) is None


def test_us_ingest_stop_event_drains_stream_cleanly() -> None:
    clock = FakeClock(datetime(2030, 1, 2, 8, 0, tzinfo=ET))
    stop = asyncio.Event()
    started = asyncio.Event()
    stream_drained = False

    async def fake_stream(stream_stop: asyncio.Event) -> None:
        nonlocal stream_drained
        started.set()
        await stream_stop.wait()
        stream_drained = True

    async def fake_poll_delayed(now: datetime, _symbols: Sequence[str]) -> PollOutcome:
        return PollOutcome("closed", 0, 0, 0, 0, 0, "closed")

    async def fake_poll_fx(_now: datetime) -> None:
        return None

    class _ClosedFreshness:
        def market_status(self, _market: str, _now: datetime) -> MarketStatus:
            return "closed"

        def has_recent_ok(self, _market: str, _now: datetime, _opens_at: datetime) -> bool:
            return False

        def mark_delayed(self, _symbols: Sequence[str]) -> None:
            return None

    class _NoopBus:
        def publish_sys(self, _msg: object) -> int:
            return 0

    class _FakeValkey:
        def get(self, _key: str) -> None:
            return None

        def set(self, _key: str, _val: str) -> None:
            return None

    async def _run() -> None:
        task = asyncio.create_task(
            run_us_ingest(
                clock=clock.now,
                sleep=asyncio.sleep,
                poll_delayed=fake_poll_delayed,
                poll_fx=fake_poll_fx,
                session_lookup=_session_2030_01_02,
                freshness=_ClosedFreshness(),  # type: ignore[arg-type]
                bus=_NoopBus(),  # type: ignore[arg-type]
                valkey=_FakeValkey(),  # type: ignore[arg-type]
                stream_runner=fake_stream,
                stop_event=stop,
            )
        )
        await asyncio.wait_for(started.wait(), timeout=2.0)
        stop.set()
        await asyncio.wait_for(task, timeout=2.0)

    asyncio.run(_run())
    assert stream_drained


@pytest.mark.redis
def test_us_ingest_logs_crashed_stream_task_and_marks_delayed(
    valkey_us: redis.Redis, caplog: pytest.LogCaptureFixture
) -> None:
    clock = FakeClock(datetime(2030, 1, 2, 10, 0, tzinfo=ET))
    freshness = Freshness(valkey_us, session_window=_session_2030_01_02)
    freshness.mark_success("AAPL.US", "realtime", clock.now())
    active_delayed: set[str] = set()

    async def crashing_stream(_stream_stop: asyncio.Event) -> None:
        raise RuntimeError("boom-stream-crash")

    async def fake_poll_delayed(now: datetime, symbols: Sequence[str]) -> PollOutcome:
        return PollOutcome("success", len(symbols), 0, 0, len(symbols), 0, "open")

    async def fake_poll_fx(_now: datetime) -> None:
        return None

    async def yield_then_sleep(seconds: float) -> None:
        await asyncio.sleep(0)
        await clock.sleep(seconds)

    with caplog.at_level(logging.ERROR):
        asyncio.run(
            run_us_ingest(
                clock=clock.now,
                sleep=yield_then_sleep,
                poll_delayed=fake_poll_delayed,
                poll_fx=fake_poll_fx,
                session_lookup=_session_2030_01_02,
                freshness=freshness,
                bus=TickBus(valkey_us),
                valkey=valkey_us,
                realtime_symbols=["AAPL.US"],
                delayed_symbols=["ABT.US"],
                active_delayed_symbols=active_delayed,
                stream_runner=crashing_stream,
                max_ticks=3,
            )
        )

    assert "US realtime stream task failed" in caplog.text
    assert "boom-stream-crash" in caplog.text
    assert "AAPL.US" in active_delayed
    assert valkey_us.hget("fresh:AAPL.US", "class") == "delayed"


@pytest.mark.redis
def test_us_ingest_recovery_throttles_failed_backfill_between_15m_slots(
    valkey_us: redis.Redis,
) -> None:
    clock = FakeClock(datetime(2030, 1, 2, 10, 35, tzinfo=ET))
    freshness = Freshness(valkey_us, session_window=_session_2030_01_02)
    valkey_us.set("market:us:status", "degraded")
    freshness.mark_success("AAPL.US", "realtime", clock.now(), at=clock.now())

    poll_calls: list[datetime] = []

    async def failing_poll_delayed(now: datetime, symbols: Sequence[str]) -> PollOutcome:
        poll_calls.append(now.astimezone(ET))
        return PollOutcome("failed", len(symbols), 0, 0, 0, len(symbols), "degraded")

    async def fake_poll_fx(_now: datetime) -> None:
        return None

    # Step 10 ticks: 10:35..10:44 ET (all between :31 and :46 slots while has_recent_ok=True).
    asyncio.run(
        run_us_ingest(
            clock=clock.now,
            sleep=clock.sleep,
            poll_delayed=failing_poll_delayed,
            poll_fx=fake_poll_fx,
            session_lookup=_session_2030_01_02,
            freshness=freshness,
            bus=TickBus(valkey_us),
            valkey=valkey_us,
            delayed_symbols=["ABT.US"],
            realtime_symbols=["AAPL.US"],
            max_ticks=10,
        )
    )

    # Immediate attempt at 10:35, then throttled across 10:36..10:44 instead of hammering every 60s.
    assert [dt.minute for dt in poll_calls] == [35]
    assert valkey_us.get("market:us:status") == "degraded"


def test_cli_ingest_us_arg_parsing_and_delayed_only_logging() -> None:
    args_default = cli._parse_args(["ingest-us"])
    assert args_default.command == "ingest-us"
    assert args_default.us_realtime is False

    args_rt = cli._parse_args(["ingest-us", "--us-realtime"])
    assert args_rt.command == "ingest-us"
    assert args_rt.us_realtime is True

    enabled, msg_no_flag = resolve_us_realtime_mode(
        False, {"ALPACA_API_KEY": "k1", "ALPACA_API_SECRET": "s1"}
    )
    assert enabled is False
    assert msg_no_flag == "running delayed-only (--us-realtime not set)"

    enabled_no_key, msg_no_key = resolve_us_realtime_mode(
        True, {"ALPACA_API_KEY": "", "ALPACA_API_SECRET": "secret_val"}
    )
    assert enabled_no_key is False
    assert "ALPACA_API_KEY" in msg_no_key
    assert "secret_val" not in msg_no_key

    enabled_no_secret, msg_no_secret = resolve_us_realtime_mode(
        True, {"ALPACA_API_KEY": "key_val", "ALPACA_API_SECRET": ""}
    )
    assert enabled_no_secret is False
    assert "ALPACA_API_SECRET" in msg_no_secret
    assert "key_val" not in msg_no_secret

    enabled_ok, _ = resolve_us_realtime_mode(
        True, {"ALPACA_API_KEY": "k1", "ALPACA_API_SECRET": "s1"}
    )
    assert enabled_ok is True
    assert json.loads(json.dumps({"ok": True})) == {"ok": True}


def test_cli_ingest_us_async_wires_real_fx_poller(monkeypatch: pytest.MonkeyPatch) -> None:
    from contextlib import nullcontext

    fx_fixture = json.loads(
        (Path(__file__).parent / "fixtures" / "yahoo" / "chart_eurusd_15m.json").read_text(
            encoding="utf-8"
        )
    )
    upserted: list[object] = []

    class _FakeFxRepo:
        def __init__(self, *args: object, **kwargs: object) -> None:
            del args, kwargs

        def upsert_rate(self, row: object) -> None:
            upserted.append(row)

        def close(self) -> None:
            return None

    class _FakeRepo:
        def __init__(self, *args: object, **kwargs: object) -> None:
            del args, kwargs

        def session_for(self, _market: str, _moment: datetime) -> None:
            return None

        def close(self) -> None:
            return None

    wired_buses: list[object] = []

    async def fake_run_us_ingest(**kwargs: Any) -> None:
        wired_buses.append(kwargs["bus"])
        await kwargs["poll_fx"](datetime(2026, 12, 12, 0, 0, tzinfo=UTC))

    def handler(_request: Any) -> Any:
        import httpx

        return httpx.Response(200, json=fx_fixture)

    import httpx

    monkeypatch.setattr(cli, "connect", lambda *_a, **_kw: nullcontext(object()))
    monkeypatch.setattr(cli, "load_us_baskets", lambda _conn: ([], ["AAPL.US"]))
    monkeypatch.setattr(cli, "UsBarsRepo", _FakeRepo)
    monkeypatch.setattr(cli, "PgRealtimeBarsStore", _FakeRepo)
    monkeypatch.setattr(cli, "FxRatesRepo", _FakeFxRepo)
    monkeypatch.setattr(cli, "run_us_ingest", fake_run_us_ingest)
    real_async_client = httpx.AsyncClient
    monkeypatch.setattr(
        cli.httpx,
        "AsyncClient",
        lambda *args, **kwargs: real_async_client(
            *args, transport=httpx.MockTransport(handler), **kwargs
        ),
    )

    class _FakeValkey:
        def get(self, _key: str) -> None:
            return None

        def set(self, _key: str, _val: str) -> None:
            return None

    from gemtrade_data.config import Settings

    settings = Settings.from_env({"DATABASE_URL": "postgres://unused"})
    rc = asyncio.run(cli._run_ingest_us_async(settings, _FakeValkey(), "", "", False))  # type: ignore[arg-type]
    assert rc == cli.EXIT_SUCCESS
    assert len(upserted) == 3
    assert len(wired_buses) == 1
    assert isinstance(wired_buses[0], MarketSysBus)


def _seed_listed_us_stock(conn: psycopg.Connection, symbol: str, groups: Sequence[str]) -> None:
    conn.execute(
        """
        INSERT INTO instruments
          (symbol, exchange, name, kind, price_scale, status, market, currency)
        VALUES (%s, 'NYSE', %s, 'stock', 2, 'listed', 'us', 'USD')
        """,
        (symbol, symbol),
    )
    for code in groups:
        conn.execute("INSERT INTO instrument_groups (code, symbol) VALUES (%s, %s)", (code, symbol))


def _seed_international_position(
    conn: psycopg.Connection, symbol: str, *, kind: str = "international", qty_held: int = 0
) -> None:
    user_id = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO users (id, email, password_hash, nickname, terms_accepted_at,"
        " email_verified_at) VALUES (%s, %s, 'hash', %s, now(), now())",
        (user_id, f"held-{user_id}@example.com", f"h-{user_id[:8]}"),
    )
    account_id = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO paper_accounts (id, user_id, kind, purpose, period_no, initial_cash, status)"
        " VALUES (%s, %s, %s, 'personal', 1, 1000000, 'active')",
        (account_id, user_id, kind),
    )
    conn.execute(
        "INSERT INTO positions (account_id, symbol, qty_available, qty_held, qty_pending)"
        " VALUES (%s, %s, 0, %s, 0)",
        (account_id, symbol, qty_held),
    )


@pytest.mark.db
def test_load_us_baskets_adds_held_symbols_that_left_the_basket(
    db_conn: psycopg.Connection,
) -> None:
    """C-F1 / B5 (BR-171): a symbol dropped from US_UNIVERSE but still held stays polled."""
    _seed_listed_us_stock(db_conn, "AAPL.US", ["US_UNIVERSE", "US_REALTIME"])
    _seed_listed_us_stock(db_conn, "ABT.US", ["US_UNIVERSE"])
    _seed_listed_us_stock(db_conn, "XYZ.US", [])
    _seed_listed_us_stock(db_conn, "OLD.US", [])
    _seed_international_position(db_conn, "XYZ.US", qty_held=10)
    _seed_international_position(db_conn, "OLD.US", qty_held=0)

    realtime, delayed = load_us_baskets(db_conn)

    assert realtime == ["AAPL.US"]
    assert delayed == ["ABT.US", "XYZ.US"]


def test_us_ingest_polls_held_symbols_fetched_on_each_delayed_cycle() -> None:
    """C-F1 / B5: a symbol that becomes held mid-session is polled on the next delayed cycle."""
    clock = FakeClock(datetime(2030, 1, 2, 10, 0, tzinfo=ET))
    delayed_calls: list[list[str]] = []
    held_by_cycle = iter([["XYZ.US"], ["XYZ.US", "NEW.US"]])

    async def fake_poll_delayed(_now: datetime, symbols: Sequence[str]) -> PollOutcome:
        delayed_calls.append(list(symbols))
        return PollOutcome("success", len(symbols), 0, 0, len(symbols), 0, "open")

    async def fake_poll_fx(_now: datetime) -> None:
        return None

    class _OpenFreshness:
        def market_status(self, _market: str, _now: datetime) -> MarketStatus:
            return "open"

        def has_recent_ok(self, _market: str, _now: datetime, _opens_at: datetime) -> bool:
            return True

    class _NoopBus:
        def publish_sys(self, _msg: object) -> int:
            return 0

    class _FakeValkey:
        def get(self, _key: str) -> None:
            return None

        def set(self, _key: str, _val: str) -> None:
            return None

    asyncio.run(
        run_us_ingest(
            clock=clock.now,
            sleep=clock.sleep,
            poll_delayed=fake_poll_delayed,
            poll_fx=fake_poll_fx,
            session_lookup=_session_2030_01_02,
            freshness=_OpenFreshness(),  # type: ignore[arg-type]
            bus=_NoopBus(),  # type: ignore[arg-type]
            valkey=_FakeValkey(),  # type: ignore[arg-type]
            delayed_symbols=["ABT.US"],
            realtime_symbols=["AAPL.US"],
            held_symbols=lambda: next(held_by_cycle),
            max_ticks=20,
        )
    )

    assert delayed_calls == [
        ["AAPL.US", "ABT.US", "XYZ.US"],
        ["AAPL.US", "ABT.US", "NEW.US", "XYZ.US"],
    ]


class _OpenStatusFreshness:
    def market_status(self, _market: str, _now: datetime) -> MarketStatus:
        return "open"

    def has_recent_ok(self, _market: str, _now: datetime, _opens_at: datetime) -> bool:
        return True

    def mark_delayed(self, _symbols: Sequence[str]) -> None:
        return None


class _SilentBus:
    def publish_sys(self, _msg: object) -> int:
        return 0


class _MemoryValkey:
    def __init__(self) -> None:
        self.values: dict[str, str] = {}

    def get(self, key: str) -> str | None:
        return self.values.get(key)

    def set(self, key: str, value: str) -> None:
        self.values[key] = value


def test_us_ingest_slow_fx_poll_does_not_drop_the_delayed_slot() -> None:
    """B4: a 90 s FX poll on the 10:00 tick must not swallow the 10:01 delayed slot."""
    clock = FakeClock(datetime(2030, 1, 2, 10, 0, tzinfo=ET))
    delayed_calls: list[datetime] = []

    async def fake_poll_delayed(now: datetime, symbols: Sequence[str]) -> PollOutcome:
        delayed_calls.append(now.astimezone(ET))
        return PollOutcome("success", len(symbols), 0, 0, len(symbols), 0, "open")

    async def slow_poll_fx(_now: datetime) -> None:
        await clock.sleep(90)

    asyncio.run(
        run_us_ingest(
            clock=clock.now,
            sleep=clock.sleep,
            poll_delayed=fake_poll_delayed,
            poll_fx=slow_poll_fx,
            session_lookup=_session_2030_01_02,
            freshness=_OpenStatusFreshness(),  # type: ignore[arg-type]
            bus=_SilentBus(),  # type: ignore[arg-type]
            valkey=_MemoryValkey(),  # type: ignore[arg-type]
            delayed_symbols=["ABT.US"],
            max_ticks=4,
        )
    )

    assert len(delayed_calls) == 1
    assert delayed_calls[0] >= datetime(2030, 1, 2, 10, 1, tzinfo=ET)
    assert delayed_calls[0] < datetime(2030, 1, 2, 10, 16, tzinfo=ET)


def test_us_ingest_logs_a_delayed_slot_missed_after_the_poll_window(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """B4: a slot that can no longer run (post-close window over) is logged, never silent."""
    clock = FakeClock(datetime(2030, 1, 2, 16, 15, tzinfo=ET))
    delayed_calls: list[datetime] = []

    async def fake_poll_delayed(now: datetime, symbols: Sequence[str]) -> PollOutcome:
        delayed_calls.append(now.astimezone(ET))
        return PollOutcome("success", len(symbols), 0, 0, len(symbols), 0, "closed")

    async def stalled_poll_fx(_now: datetime) -> None:
        await clock.sleep(20 * 60)

    with caplog.at_level(logging.WARNING):
        asyncio.run(
            run_us_ingest(
                clock=clock.now,
                sleep=clock.sleep,
                poll_delayed=fake_poll_delayed,
                poll_fx=stalled_poll_fx,
                session_lookup=_session_2030_01_02,
                freshness=_OpenStatusFreshness(),  # type: ignore[arg-type]
                bus=_SilentBus(),  # type: ignore[arg-type]
                valkey=_MemoryValkey(),  # type: ignore[arg-type]
                delayed_symbols=["ABT.US"],
                max_ticks=2,
            )
        )

    assert delayed_calls == []
    assert "missed" in caplog.text
    assert "2030-01-02T21:16:00" in caplog.text


def test_us_ingest_loop_survives_a_db_error_and_keeps_polling(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """B6: one failed DB read in a tick is logged; the loop backs off and keeps ticking."""
    clock = FakeClock(datetime(2030, 1, 2, 10, 1, tzinfo=ET))
    delayed_calls: list[datetime] = []
    lookups = 0

    def flaky_session_lookup(market: str, moment: datetime) -> SessionWindow | None:
        nonlocal lookups
        lookups += 1
        if lookups == 1:
            raise psycopg.OperationalError("server closed the connection unexpectedly")
        return _session_2030_01_02(market, moment)

    async def fake_poll_delayed(now: datetime, symbols: Sequence[str]) -> PollOutcome:
        delayed_calls.append(now.astimezone(ET))
        return PollOutcome("success", len(symbols), 0, 0, len(symbols), 0, "open")

    async def fake_poll_fx(_now: datetime) -> None:
        return None

    with caplog.at_level(logging.ERROR):
        asyncio.run(
            run_us_ingest(
                clock=clock.now,
                sleep=clock.sleep,
                poll_delayed=fake_poll_delayed,
                poll_fx=fake_poll_fx,
                session_lookup=flaky_session_lookup,
                freshness=_OpenStatusFreshness(),  # type: ignore[arg-type]
                bus=_SilentBus(),  # type: ignore[arg-type]
                valkey=_MemoryValkey(),  # type: ignore[arg-type]
                delayed_symbols=["ABT.US"],
                max_ticks=3,
            )
        )

    assert "server closed the connection unexpectedly" in caplog.text
    assert [(dt.hour, dt.minute) for dt in delayed_calls] == [(10, 1)]


def test_us_ingest_restarts_a_crashed_stream_task_but_not_a_final_outcome() -> None:
    """B1: an unexpected stream crash is restarted with backoff; auth_failed is final."""
    clock = FakeClock(datetime(2030, 1, 2, 10, 0, tzinfo=ET))
    calls: list[str] = []
    outcomes: list[object] = [ValueError("bad frame"), "auth_failed"]

    async def flaky_stream(_stream_stop: asyncio.Event) -> object:
        calls.append("run")
        outcome = outcomes.pop(0) if outcomes else "stopped"
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    async def fake_poll_delayed(_now: datetime, symbols: Sequence[str]) -> PollOutcome:
        return PollOutcome("success", len(symbols), 0, 0, len(symbols), 0, "open")

    async def fake_poll_fx(_now: datetime) -> None:
        return None

    async def yielding_sleep(seconds: float) -> None:
        await asyncio.sleep(0)
        await clock.sleep(seconds)

    asyncio.run(
        run_us_ingest(
            clock=clock.now,
            sleep=yielding_sleep,
            poll_delayed=fake_poll_delayed,
            poll_fx=fake_poll_fx,
            session_lookup=_session_2030_01_02,
            freshness=_OpenStatusFreshness(),  # type: ignore[arg-type]
            bus=_SilentBus(),  # type: ignore[arg-type]
            valkey=_MemoryValkey(),  # type: ignore[arg-type]
            realtime_symbols=["AAPL.US"],
            stream_runner=flaky_stream,
            max_ticks=8,
        )
    )

    assert calls == ["run", "run"]

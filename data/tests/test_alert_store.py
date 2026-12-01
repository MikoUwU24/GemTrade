"""Postgres integration tests for PgAlertStore, load_recent_bars_1m, and Processor alert wiring."""

from __future__ import annotations

import datetime
import itertools
import json
import uuid
from collections.abc import Iterator

import psycopg
import pytest
import redis

from gemtrade_data.alerts.engine import AlertEngine
from gemtrade_data.alerts.store import Firing, FiringOutcome, PgAlertStore
from gemtrade_data.contracts import ALERTS_CHANGED_CHANNEL
from gemtrade_data.contracts._generated import Side, Tick
from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.marketdata.bus import TickBus
from gemtrade_data.marketdata.clock import ReplayClock
from gemtrade_data.realtime.bars_repo import Bar1mRow, load_recent_bars_1m, upsert_bars_1m
from gemtrade_data.realtime.processor import (
    GROUP,
    PENDING_FIRINGS_KEY,
    PgProcessorStore,
    Processor,
    ProcessorDeps,
    ProcessorOptions,
)

T0 = int(datetime.datetime(2030, 6, 10, 2, 30, tzinfo=datetime.UTC).timestamp() * 1000)
T0_DT = datetime.datetime(2030, 6, 10, 2, 30, tzinfo=datetime.UTC)
EXPIRES_AT = datetime.datetime(2030, 12, 31, 17, 0, tzinfo=datetime.UTC)


@pytest.fixture
def alert_user(db_conn: psycopg.Connection) -> Iterator[str]:
    user_id = str(uuid.uuid4())
    email = f"alert-test-{user_id}@example.com"
    db_conn.execute(
        "INSERT INTO users"
        " (id, email, password_hash, nickname, terms_accepted_at, email_verified_at)"
        " VALUES (%s, %s, 'hash', %s, %s, %s)",
        (user_id, email, f"nick-{user_id[:8]}", T0_DT, T0_DT),
    )
    upsert_instruments(db_conn, [InstrumentInfo("FPT", "HOSE", "FPT", "stock", 0)])
    db_conn.commit()
    try:
        yield user_id
    finally:
        db_conn.rollback()
        db_conn.execute("DELETE FROM users WHERE id = %s", (user_id,))
        db_conn.commit()


def _insert_alert(
    conn: psycopg.Connection,
    user_id: str,
    *,
    symbol: str = "FPT",
    mode: str = "every_bar",
    threshold: int = 125_000,
    tick_price: bool = True,
) -> str:
    alert_id = str(uuid.uuid4())
    condition = json.dumps(
        {
            "all": [
                {
                    "left": {"kind": "price"},
                    "op": ">=",
                    "right": {"kind": "const", "value": threshold},
                }
            ]
        }
    )
    conn.execute(
        """
        INSERT INTO alerts (
            id, user_id, symbol, timeframe, condition, mode,
            cooldown_sec, tick_price, status, expires_at, created_at, updated_at
        )
        VALUES (%s, %s, %s, '1m', %s::jsonb, %s, 300, %s, 'active', %s, %s, %s)
        """,
        (alert_id, user_id, symbol, condition, mode, tick_price, EXPIRES_AT, T0_DT, T0_DT),
    )
    conn.commit()
    return alert_id


@pytest.mark.db
def test_record_firing_twice_for_same_bar_is_a_duplicate_with_one_event_and_notification(
    db_conn: psycopg.Connection, alert_user: str
) -> None:
    alert_id = _insert_alert(db_conn, alert_user, mode="every_bar")
    store = PgAlertStore(lambda: db_conn)
    firing = Firing(
        alert_id=alert_id,
        user_id=alert_user,
        symbol="FPT",
        bar_ts_ms=T0,
        payload={"alertId": alert_id, "symbol": "FPT", "price": 125_000},
        fires_once=False,
    )

    first = store.record_firing(firing, now=T0_DT, fires_once=False)
    second = store.record_firing(firing, now=T0_DT, fires_once=False)

    assert first.status == "recorded" and first.notification_id is not None
    assert second == FiringOutcome("duplicate")

    event_count = db_conn.execute(
        "SELECT count(*) FROM alert_events WHERE alert_id = %s", (alert_id,)
    ).fetchone()
    notif_count = db_conn.execute(
        "SELECT count(*) FROM notifications WHERE user_id = %s AND type = 'alert_fired'",
        (alert_user,),
    ).fetchone()
    assert event_count is not None and event_count[0] == 1
    assert notif_count is not None and notif_count[0] == 1


@pytest.mark.db
def test_once_alert_becomes_fired(db_conn: psycopg.Connection, alert_user: str) -> None:
    alert_id = _insert_alert(db_conn, alert_user, mode="once")
    store = PgAlertStore(lambda: db_conn)
    firing = Firing(
        alert_id=alert_id,
        user_id=alert_user,
        symbol="FPT",
        bar_ts_ms=T0,
        payload={"alertId": alert_id, "symbol": "FPT", "price": 125_000},
        fires_once=True,
    )

    outcome = store.record_firing(firing, now=T0_DT, fires_once=True)
    assert outcome.notification_id is not None

    row = db_conn.execute(
        "SELECT status, last_fired_at, last_fired_bar_ts FROM alerts WHERE id = %s",
        (alert_id,),
    ).fetchone()
    assert row is not None
    assert row[0] == "fired"
    assert row[1] == T0_DT
    assert row[2] == T0_DT


@pytest.mark.db
def test_load_recent_bars_1m_returns_ascending_bars_up_to_limit(
    db_conn: psycopg.Connection,
) -> None:
    upsert_instruments(db_conn, [InstrumentInfo("FPT", "HOSE", "FPT", "stock", 0)])
    rows = [
        Bar1mRow(
            symbol="FPT",
            ts=T0_DT + datetime.timedelta(minutes=i),
            open=100_000 + i,
            high=100_000 + i,
            low=100_000 + i,
            close=100_000 + i,
            volume=100 + i,
        )
        for i in range(5)
    ]
    upsert_bars_1m(db_conn, rows)
    db_conn.commit()

    loaded = load_recent_bars_1m(db_conn, ["FPT"], limit=3)
    assert len(loaded["FPT"]) == 3
    assert [b.close for b in loaded["FPT"]] == [100_002, 100_003, 100_004]
    assert loaded["FPT"][0].start_ms < loaded["FPT"][1].start_ms < loaded["FPT"][2].start_ms


@pytest.mark.db
@pytest.mark.redis
def test_processor_publishes_notification_after_commit_and_handles_alerts_changed(
    db_conn: psycopg.Connection, valkey: redis.Redis, alert_user: str
) -> None:
    clock = ReplayClock()
    alert_store = PgAlertStore(lambda: db_conn)
    engine = AlertEngine(alert_store, clock)
    proc_store = PgProcessorStore(lambda: db_conn)
    seconds = itertools.count()
    deps = ProcessorDeps(
        valkey, proc_store, clock, monotonic=lambda: float(next(seconds)), alerts=engine
    )
    processor = Processor(
        deps, ProcessorOptions(consumer="alert-test", batch_size=10, block_ms=None)
    )
    processor.start()
    user_sub = valkey.pubsub()
    try:
        user_sub.subscribe(f"user:{alert_user}")
        # Wait for subscription ack
        user_sub.get_message(timeout=1.0)

        # Create alert AFTER processor started and notify via alerts:changed
        alert_id = _insert_alert(db_conn, alert_user, mode="once", threshold=125_000)
        # Wait until processor's pubsub subscription is registered on alerts:changed
        assert valkey.pubsub_numsub(ALERTS_CHANGED_CHANNEL)[0][1] >= 1
        valkey.publish(ALERTS_CHANGED_CHANNEL, json.dumps({"id": alert_id, "op": "upsert"}))
        # Drain alerts:changed before publishing ticks so the alert is loaded deterministically
        processor.step()

        bus = TickBus(valkey, approximate=False)
        bus.publish_tick(
            Tick(v=1, src="replay", sym="FPT", ts=T0 + 1_000, px=124_000, vol=10, side=Side.B)
        )
        bus.publish_tick(
            Tick(v=1, src="replay", sym="FPT", ts=T0 + 2_000, px=125_500, vol=10, side=Side.B)
        )
        processor.step()
        processor.step()

        received: list[dict[str, object]] = []
        while (msg := user_sub.get_message(timeout=0.2)) is not None:
            if msg["type"] == "message":
                received.append(json.loads(str(msg["data"])))
    finally:
        user_sub.close()
        processor.close()

    assert len(received) == 1
    assert received[0]["evt"] == "notification"
    assert received[0]["type"] == "alert_fired"
    assert isinstance(received[0]["id"], str)
    assert int(valkey.xpending("md:ticks", GROUP)["pending"]) == 0


def _firing(alert_id: str, user_id: str, *, fires_once: bool) -> Firing:
    return Firing(
        alert_id=alert_id,
        user_id=user_id,
        symbol="FPT",
        bar_ts_ms=T0,
        payload={"alertId": alert_id, "symbol": "FPT", "price": 125_000},
        fires_once=fires_once,
    )


@pytest.mark.db
@pytest.mark.parametrize("fires_once", [True, False])
def test_record_firing_on_a_paused_alert_writes_nothing_and_keeps_it_paused(
    db_conn: psycopg.Connection, alert_user: str, fires_once: bool
) -> None:
    alert_id = _insert_alert(db_conn, alert_user, mode="once" if fires_once else "every_bar")
    db_conn.execute("UPDATE alerts SET status = 'paused' WHERE id = %s", (alert_id,))
    db_conn.commit()
    store = PgAlertStore(lambda: db_conn)

    outcome = store.record_firing(
        _firing(alert_id, alert_user, fires_once=fires_once), now=T0_DT, fires_once=fires_once
    )

    assert outcome == FiringOutcome("inactive")
    status = db_conn.execute("SELECT status FROM alerts WHERE id = %s", (alert_id,)).fetchone()
    events = db_conn.execute(
        "SELECT count(*) FROM alert_events WHERE alert_id = %s", (alert_id,)
    ).fetchone()
    assert status == ("paused",)
    assert events == (0,)


@pytest.mark.db
def test_record_firing_on_a_deleted_alert_is_inactive_not_a_foreign_key_error(
    db_conn: psycopg.Connection, alert_user: str
) -> None:
    alert_id = _insert_alert(db_conn, alert_user, mode="every_bar")
    db_conn.execute("DELETE FROM alerts WHERE id = %s", (alert_id,))
    db_conn.commit()
    store = PgAlertStore(lambda: db_conn)

    outcome = store.record_firing(
        _firing(alert_id, alert_user, fires_once=False), now=T0_DT, fires_once=False
    )

    assert outcome == FiringOutcome("inactive")


@pytest.mark.db
@pytest.mark.redis
def test_processor_keeps_quotes_flowing_and_retries_firing_after_db_outage(
    db_conn: psycopg.Connection, valkey: redis.Redis, alert_user: str
) -> None:
    alert_id = _insert_alert(db_conn, alert_user, mode="once", threshold=125_000)
    real_store = PgAlertStore(lambda: db_conn)
    outage = {"down": True}

    class FlakyRecordStore:
        def load_active(self, timeframe: str):  # type: ignore[no-untyped-def]
            return real_store.load_active(timeframe)

        def load_one(self, aid: str):  # type: ignore[no-untyped-def]
            return real_store.load_one(aid)

        def load_recent_bars_1m(self, symbols, limit: int = 600):  # type: ignore[no-untyped-def]
            return real_store.load_recent_bars_1m(symbols, limit=limit)

        def record_firing(self, firing: Firing, *, now: datetime.datetime, fires_once: bool):  # type: ignore[no-untyped-def]
            if outage["down"]:
                raise psycopg.OperationalError("simulated DB outage during record_firing")
            return real_store.record_firing(firing, now=now, fires_once=fires_once)

    clock = ReplayClock()
    seconds = itertools.count(step=10)
    proc_store = PgProcessorStore(lambda: db_conn)

    def make_processor() -> Processor:
        engine = AlertEngine(FlakyRecordStore(), clock)
        deps = ProcessorDeps(
            valkey, proc_store, clock, monotonic=lambda: float(next(seconds)), alerts=engine
        )
        return Processor(
            deps, ProcessorOptions(consumer="alert-fail", batch_size=10, block_ms=None)
        )

    bus = TickBus(valkey, approximate=False)
    processor = make_processor()
    processor.start()
    try:
        bus.publish_tick(
            Tick(v=1, src="replay", sym="FPT", ts=T0 + 1_000, px=125_500, vol=10, side=Side.B)
        )
        processor.step()
    finally:
        processor.close()

    # The tick is acked and its quote written; the firing waits in Valkey for Postgres.
    assert int(valkey.xpending("md:ticks", GROUP)["pending"]) == 0
    assert valkey.hexists("quote:FPT", "json")
    assert valkey.hlen(PENDING_FIRINGS_KEY) == 1

    # A restarted processor picks the queued firing up once Postgres is back.
    outage["down"] = False
    restarted = make_processor()
    restarted.start()
    try:
        restarted.step()
    finally:
        restarted.close()

    assert valkey.hlen(PENDING_FIRINGS_KEY) == 0
    status = db_conn.execute("SELECT status FROM alerts WHERE id = %s", (alert_id,)).fetchone()
    events = db_conn.execute(
        "SELECT count(*) FROM alert_events WHERE alert_id = %s", (alert_id,)
    ).fetchone()
    assert status == ("fired",)
    assert events == (1,)


@pytest.mark.db
@pytest.mark.redis
def test_processor_starts_without_postgres_for_alerts_and_loads_them_later(
    db_conn: psycopg.Connection, valkey: redis.Redis, alert_user: str
) -> None:
    _insert_alert(db_conn, alert_user, mode="once", threshold=125_000)
    real_store = PgAlertStore(lambda: db_conn)
    outage = {"down": True}

    class LateStore:
        def load_active(self, timeframe: str):  # type: ignore[no-untyped-def]
            if outage["down"]:
                raise psycopg.OperationalError("simulated DB outage at processor start")
            return real_store.load_active(timeframe)

        def load_one(self, aid: str):  # type: ignore[no-untyped-def]
            return real_store.load_one(aid)

        def load_recent_bars_1m(self, symbols, limit: int = 600):  # type: ignore[no-untyped-def]
            return real_store.load_recent_bars_1m(symbols, limit=limit)

        def record_firing(self, firing: Firing, *, now: datetime.datetime, fires_once: bool):  # type: ignore[no-untyped-def]
            return real_store.record_firing(firing, now=now, fires_once=fires_once)

    clock = ReplayClock()
    engine = AlertEngine(LateStore(), clock)
    seconds = itertools.count(step=10)
    deps = ProcessorDeps(
        valkey,
        PgProcessorStore(lambda: db_conn),
        clock,
        monotonic=lambda: float(next(seconds)),
        alerts=engine,
    )
    processor = Processor(deps, ProcessorOptions(consumer="alert-late", block_ms=None))
    bus = TickBus(valkey, approximate=False)
    processor.start()
    try:
        assert not engine.is_loaded
        bus.publish_tick(
            Tick(v=1, src="replay", sym="FPT", ts=T0 + 1_000, px=124_000, vol=10, side=Side.B)
        )
        processor.step()
        assert valkey.hexists("quote:FPT", "json")

        outage["down"] = False
        processor.step()
        assert engine.is_loaded
    finally:
        processor.close()

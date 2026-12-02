"""End-to-end replay tests for 1m RSI(14) alerts across Postgres, Valkey, and processor restart."""

from __future__ import annotations

import datetime
import itertools
import json
import os
import threading
import time
import uuid
from collections.abc import Callable, Iterator, Sequence
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import psycopg
import pytest
import redis
from conftest import handle_valkey_unreachable

from gemtrade_data.alerts.engine import AlertEngine
from gemtrade_data.alerts.model import BarInput
from gemtrade_data.alerts.store import AlertRow, Firing, FiringOutcome, PgAlertStore
from gemtrade_data.contracts._generated import Tick
from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.indicators.reference import ref_rsi, ref_warmup_bars
from gemtrade_data.marketdata.bus import TICK_STREAM, TickBus
from gemtrade_data.marketdata.clock import ReplayClock
from gemtrade_data.realtime.bars_repo import DEFAULT_RECENT_BARS_LIMIT
from gemtrade_data.realtime.processor import (
    GROUP,
    PgProcessorStore,
    Processor,
    ProcessorDeps,
    ProcessorOptions,
)

pytestmark = [pytest.mark.db, pytest.mark.redis]

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "alerts" / "fpt_1m_rsi_dip.jsonl"
DEFAULT_TEST_ALERT_VALKEY_URL = "redis://localhost:6380/11"
SAFE_ALERT_VALKEY_DB = 11

SYMBOL = "FPT"
RSI_PERIOD = 14
RSI_THRESHOLD = 30.0
COOLDOWN_SEC = 300
MINUTE_MS = 60_000
MS_PER_SECOND = 1_000

REPLAY_DAY_START = datetime.datetime(2030, 5, 6, 0, 0, tzinfo=datetime.UTC)
REPLAY_DAY_END = datetime.datetime(2030, 5, 7, 0, 0, tzinfo=datetime.UTC)
CREATED_AT = datetime.datetime(2030, 5, 6, 1, 0, tzinfo=datetime.UTC)
EXPIRES_AT = datetime.datetime(2030, 12, 31, 17, 0, tzinfo=datetime.UTC)


class _SimulatedCrashAfterRecordError(RuntimeError):
    """Raised after Postgres commits a firing but before Valkey MULTI/XACK runs."""


class _CrashAfterNFiringsStore:
    """Delegates to PgAlertStore and crashes right after the Nth committed firing."""

    def __init__(self, inner: PgAlertStore, *, crash_after: int) -> None:
        self._inner = inner
        self._crash_after = crash_after
        self.recorded_count = 0

    def load_active(self, timeframe: str) -> list[AlertRow]:
        return self._inner.load_active(timeframe)

    def load_one(self, alert_id: str) -> AlertRow | None:
        return self._inner.load_one(alert_id)

    def load_recent_bars_1m(
        self, symbols: Sequence[str], limit: int = DEFAULT_RECENT_BARS_LIMIT
    ) -> dict[str, list[BarInput]]:
        return self._inner.load_recent_bars_1m(symbols, limit=limit)

    def record_firing(
        self, firing: Firing, *, now: datetime.datetime, fires_once: bool
    ) -> FiringOutcome:
        outcome = self._inner.record_firing(firing, now=now, fires_once=fires_once)
        if outcome.status == "recorded":
            self.recorded_count += 1
            if self.recorded_count >= self._crash_after:
                raise _SimulatedCrashAfterRecordError(
                    f"simulated crash after committing firing #{self.recorded_count} before xack"
                )
        return outcome


def _wait_until(
    predicate: Callable[[], bool],
    *,
    timeout_s: float = 10.0,
    interval_s: float = 0.01,
    description: str = "condition",
) -> None:
    deadline = time.monotonic() + timeout_s
    waiter = threading.Event()
    while time.monotonic() < deadline:
        if predicate():
            return
        waiter.wait(interval_s)
    raise TimeoutError(f"Timed out after {timeout_s:.1f}s waiting for {description}")


def _alert_valkey_url() -> str:
    explicit = os.environ.get("TEST_ALERT_VALKEY_URL")
    if explicit:
        return explicit
    base = os.environ.get("TEST_VALKEY_URL")
    if base:
        parts = urlsplit(base)
        return urlunsplit((parts.scheme, parts.netloc, f"/{SAFE_ALERT_VALKEY_DB}", parts.query, ""))
    return DEFAULT_TEST_ALERT_VALKEY_URL


@pytest.fixture
def alert_valkey() -> Iterator[redis.Redis]:
    """Isolated Valkey db 11 for alert replay tests; flushed on setup and teardown."""
    url = _alert_valkey_url()
    client = redis.Redis.from_url(url, decode_responses=True, socket_connect_timeout=3)
    try:
        client.ping()
    except redis.exceptions.RedisError as exc:
        client.close()
        handle_valkey_unreachable(exc, os.environ)
    try:
        db = client.connection_pool.connection_kwargs.get("db")
        if db != SAFE_ALERT_VALKEY_DB:
            pytest.fail(f"refusing to FLUSHDB database {db!r}; expected {SAFE_ALERT_VALKEY_DB}")
        client.flushdb()
        yield client
    finally:
        try:
            client.flushdb()
        finally:
            client.close()


@pytest.fixture
def alert_user(db_conn: psycopg.Connection) -> Iterator[str]:
    """Unique test user + FPT instrument, cleaning all test rows in `finally`."""
    user_id = str(uuid.uuid4())
    email = f"alert-replay-{user_id}@example.com"
    db_conn.execute(
        "INSERT INTO users"
        " (id, email, password_hash, nickname, terms_accepted_at, email_verified_at)"
        " VALUES (%s, %s, 'hash', %s, %s, %s)",
        (user_id, email, f"replay-{user_id[:8]}", CREATED_AT, CREATED_AT),
    )
    upsert_instruments(db_conn, [InstrumentInfo(SYMBOL, "HOSE", SYMBOL, "stock", 0)])
    db_conn.commit()
    try:
        yield user_id
    finally:
        db_conn.rollback()
        db_conn.execute(
            "DELETE FROM ohlcv_1m WHERE symbol = %s AND ts >= %s AND ts < %s",
            (SYMBOL, REPLAY_DAY_START, REPLAY_DAY_END),
        )
        db_conn.execute("DELETE FROM users WHERE id = %s", (user_id,))
        db_conn.commit()


def _load_fixture_ticks() -> list[Tick]:
    lines = [line for line in FIXTURE_PATH.read_text(encoding="utf-8").splitlines() if line.strip()]
    return [Tick.model_validate_json(line) for line in lines]


def _expected_qualifying_bar_ts_ms(
    ticks: Sequence[Tick], *, cooldown_sec: int = COOLDOWN_SEC
) -> list[int]:
    """Compute exact qualifying closed-bar timestamps via reference RSI(14) + cooldown."""
    bars: list[tuple[int, int, int]] = []  # (bar_start_ms, first_tick_ts, close_px)
    for tick in ticks:
        bar_start_ms = (tick.ts // MINUTE_MS) * MINUTE_MS
        if not bars or bars[-1][0] != bar_start_ms:
            bars.append((bar_start_ms, tick.ts, tick.px))
        else:
            bars[-1] = (bars[-1][0], bars[-1][1], tick.px)

    # Bar i closes when the first tick of bar i + 1 arrives in BarBuilder.add().
    closed_bars = bars[:-1]
    close_trigger_ms = [bars[i + 1][1] for i in range(len(closed_bars))]
    closes = [float(bar[2]) for bar in closed_bars]
    warmup = ref_warmup_bars("rsi", {"n": RSI_PERIOD})
    rsi_series = ref_rsi(closes, RSI_PERIOD)

    expected: list[int] = []
    last_fired_at_ms: int | None = None
    for idx, (bar_start_ms, _first_ts, _close) in enumerate(closed_bars):
        if idx < warmup - 1:
            continue
        rsi_val = rsi_series[idx]
        if rsi_val is None or rsi_val >= RSI_THRESHOLD:
            continue
        now_ms = close_trigger_ms[idx]
        if (
            last_fired_at_ms is not None
            and now_ms - last_fired_at_ms < cooldown_sec * MS_PER_SECOND
        ):
            continue
        expected.append(bar_start_ms)
        last_fired_at_ms = now_ms
    return expected


def _insert_rsi_alert(
    conn: psycopg.Connection,
    user_id: str,
    *,
    mode: str,
    cooldown_sec: int = COOLDOWN_SEC,
) -> str:
    alert_id = str(uuid.uuid4())
    condition = json.dumps(
        {
            "all": [
                {
                    "left": {"kind": "indicator", "params": {"id": "rsi", "n": RSI_PERIOD}},
                    "op": "<",
                    "right": {"kind": "const", "value": RSI_THRESHOLD},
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
        VALUES (%s, %s, %s, '1m', %s::jsonb, %s, %s, false, 'active', %s, %s, %s)
        """,
        (
            alert_id,
            user_id,
            SYMBOL,
            condition,
            mode,
            cooldown_sec,
            EXPIRES_AT,
            CREATED_AT,
            CREATED_AT,
        ),
    )
    conn.commit()
    return alert_id


def _publish_ticks(valkey: redis.Redis, ticks: Sequence[Tick]) -> None:
    bus = TickBus(valkey, approximate=False)
    for tick in ticks:
        bus.publish_tick(tick)


def _make_processor(
    valkey: redis.Redis,
    db_conn: psycopg.Connection,
    *,
    alert_store: PgAlertStore | _CrashAfterNFiringsStore,
    consumer: str,
    batch_size: int = 1,
) -> Processor:
    clock = ReplayClock()
    engine = AlertEngine(alert_store, clock)
    proc_store = PgProcessorStore(lambda: db_conn)
    seconds = itertools.count()
    deps = ProcessorDeps(
        valkey,
        proc_store,
        clock,
        monotonic=lambda: float(next(seconds)),
        alerts=engine,
    )
    return Processor(
        deps,
        ProcessorOptions(
            consumer=consumer,
            batch_size=batch_size,
            block_ms=None,
            flush_interval_s=0.0,
        ),
    )


def _drain_processor(processor: Processor, valkey: redis.Redis, *, max_steps: int = 500) -> None:
    """Step processor until no more stream entries remain and pending count is zero."""
    idle_rounds = 0
    for _ in range(max_steps):
        handled = processor.step()
        pending = int(valkey.xpending(TICK_STREAM, GROUP)["pending"])
        if handled == 0 and pending == 0:
            idle_rounds += 1
            if idle_rounds >= 2:
                return
        else:
            idle_rounds = 0
    raise AssertionError(f"Processor did not drain {TICK_STREAM} within {max_steps} steps")


def _query_event_bar_ts_ms(conn: psycopg.Connection, alert_id: str) -> list[int]:
    rows = conn.execute(
        "SELECT bar_ts FROM alert_events WHERE alert_id = %s ORDER BY bar_ts ASC",
        (alert_id,),
    ).fetchall()
    return [int(row[0].timestamp() * MS_PER_SECOND) for row in rows]


def _query_notifications(
    conn: psycopg.Connection, user_id: str, alert_id: str
) -> list[tuple[str, str]]:
    rows = conn.execute(
        """
        SELECT id::text, dedupe_key
        FROM notifications
        WHERE user_id = %s AND type = 'alert_fired' AND dedupe_key LIKE %s
        ORDER BY created_at ASC, id ASC
        """,
        (user_id, f"alert:{alert_id}:%"),
    ).fetchall()
    return [(str(row[0]), str(row[1])) for row in rows]


def test_rsi_14_below_30_once_fires_exactly_one_event_and_notification(
    db_conn: psycopg.Connection, alert_valkey: redis.Redis, alert_user: str
) -> None:
    """AT-S7-06: RSI(14) < 30 mode='once' fires once, persists 1 event + 1 notification,
    and publishes `{"evt":"notification","type":"alert_fired",...}` on `user:{user_id}`."""
    ticks = _load_fixture_ticks()
    expected = _expected_qualifying_bar_ts_ms(ticks)
    assert len(expected) >= 2

    alert_id = _insert_rsi_alert(db_conn, alert_user, mode="once")
    channel = f"user:{alert_user}"
    user_sub = alert_valkey.pubsub()
    received: list[dict[str, object]] = []
    processor = _make_processor(
        alert_valkey,
        db_conn,
        alert_store=PgAlertStore(lambda: db_conn),
        consumer="replay-once",
    )
    try:
        user_sub.subscribe(channel)
        _wait_until(
            lambda: int(alert_valkey.pubsub_numsub(channel)[0][1]) > 0,
            description=f"PUBSUB NUMSUB {channel} > 0",
        )
        # Drain subscribe confirmation message.
        user_sub.get_message(timeout=0.0)

        processor.start()
        _publish_ticks(alert_valkey, ticks)
        _drain_processor(processor, alert_valkey)

        def _poll_notification() -> bool:
            while (msg := user_sub.get_message(timeout=0.0)) is not None:
                if msg["type"] == "message":
                    received.append(json.loads(str(msg["data"])))
            return len(received) >= 1

        _wait_until(_poll_notification, description="alert_fired pub/sub notification")
    finally:
        user_sub.close()
        processor.close()

    fired_bars = _query_event_bar_ts_ms(db_conn, alert_id)
    notifications = _query_notifications(db_conn, alert_user, alert_id)
    status_row = db_conn.execute("SELECT status FROM alerts WHERE id = %s", (alert_id,)).fetchone()

    assert fired_bars == [expected[0]]
    assert len(notifications) == 1
    assert status_row is not None and status_row[0] == "fired"
    assert len(received) == 1
    assert received[0]["evt"] == "notification"
    assert received[0]["type"] == "alert_fired"
    assert received[0]["id"] == notifications[0][0]
    assert int(alert_valkey.xpending(TICK_STREAM, GROUP)["pending"]) == 0


def test_rsi_14_below_30_every_bar_fires_on_each_qualifying_bar_once(
    db_conn: psycopg.Connection, alert_valkey: redis.Redis, alert_user: str
) -> None:
    """every_bar fires once per qualifying bar matching reference RSI(14) + 300s cooldown."""
    ticks = _load_fixture_ticks()
    expected = _expected_qualifying_bar_ts_ms(ticks, cooldown_sec=COOLDOWN_SEC)
    assert len(expected) >= 2

    alert_id = _insert_rsi_alert(db_conn, alert_user, mode="every_bar", cooldown_sec=COOLDOWN_SEC)
    processor = _make_processor(
        alert_valkey,
        db_conn,
        alert_store=PgAlertStore(lambda: db_conn),
        consumer="replay-every-bar",
    )
    try:
        processor.start()
        _publish_ticks(alert_valkey, ticks)
        _drain_processor(processor, alert_valkey)
    finally:
        processor.close()

    fired_bars = _query_event_bar_ts_ms(db_conn, alert_id)
    notifications = _query_notifications(db_conn, alert_user, alert_id)
    status_row = db_conn.execute("SELECT status FROM alerts WHERE id = %s", (alert_id,)).fetchone()

    assert fired_bars == expected
    assert len(set(fired_bars)) == len(expected)
    assert len(notifications) == len(expected)
    assert status_row is not None and status_row[0] == "active"
    assert int(alert_valkey.xpending(TICK_STREAM, GROUP)["pending"]) == 0


def test_restart_mid_replay_does_not_fire_again(
    db_conn: psycopg.Connection, alert_valkey: redis.Redis, alert_user: str
) -> None:
    """Review Focus 2: processor crashes right after record_firing commits to Postgres
    but before Valkey XACK; restarted processor redelivers pending ticks with no duplicate
    events or notifications for either `once` or `every_bar`."""
    ticks = _load_fixture_ticks()
    expected = _expected_qualifying_bar_ts_ms(ticks, cooldown_sec=COOLDOWN_SEC)
    assert len(expected) >= 2

    once_id = _insert_rsi_alert(db_conn, alert_user, mode="once", cooldown_sec=COOLDOWN_SEC)
    every_id = _insert_rsi_alert(db_conn, alert_user, mode="every_bar", cooldown_sec=COOLDOWN_SEC)

    consumer = "replay-restart"
    crashing_store = _CrashAfterNFiringsStore(PgAlertStore(lambda: db_conn), crash_after=2)
    proc_a = _make_processor(
        alert_valkey,
        db_conn,
        alert_store=crashing_store,
        consumer=consumer,
        batch_size=1,
    )
    try:
        proc_a.start()
        _publish_ticks(alert_valkey, ticks)
        with pytest.raises(_SimulatedCrashAfterRecordError):
            for _ in range(500):
                proc_a.step()
    finally:
        proc_a.close()

    # Mid-crash: firing committed to Postgres, stream entry still pending (unacked) in Valkey.
    pending_before_restart = int(alert_valkey.xpending(TICK_STREAM, GROUP)["pending"])
    assert pending_before_restart > 0
    assert _query_event_bar_ts_ms(db_conn, once_id) == [expected[0]]
    assert _query_event_bar_ts_ms(db_conn, every_id) == [expected[0]]

    # Restart: fresh AlertEngine warmed from ohlcv_1m, same consumer drains pending via "0".
    proc_b = _make_processor(
        alert_valkey,
        db_conn,
        alert_store=PgAlertStore(lambda: db_conn),
        consumer=consumer,
        batch_size=1,
    )
    try:
        proc_b.start()
        _drain_processor(proc_b, alert_valkey)
    finally:
        proc_b.close()

    once_bars = _query_event_bar_ts_ms(db_conn, once_id)
    every_bars = _query_event_bar_ts_ms(db_conn, every_id)
    once_notifs = _query_notifications(db_conn, alert_user, once_id)
    every_notifs = _query_notifications(db_conn, alert_user, every_id)
    once_status = db_conn.execute("SELECT status FROM alerts WHERE id = %s", (once_id,)).fetchone()

    assert once_bars == [expected[0]]
    assert len(once_notifs) == 1
    assert once_status is not None and once_status[0] == "fired"
    assert every_bars == expected
    assert len(set(every_bars)) == len(expected)
    assert len(every_notifs) == len(expected)
    assert int(alert_valkey.xpending(TICK_STREAM, GROUP)["pending"]) == 0

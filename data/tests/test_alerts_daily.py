"""Postgres integration tests for 1D alert evaluation and alert housekeeping (P5 Task 6)."""

from __future__ import annotations

import datetime
import json
import logging
import uuid
from collections.abc import Iterator, Sequence

import psycopg
import pytest

from gemtrade_data.alerts.model import BarInput
from gemtrade_data.alerts.store import AlertRow, Firing, FiringOutcome, PgAlertStore
from gemtrade_data.db.repo import upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.jobs.alerts_daily import (
    AlertRunReport,
    HousekeepingReport,
    evaluate_daily_alerts,
    run_alert_housekeeping,
)
from gemtrade_data.jobs.futures_daily_bars import build_futures_daily_bars
from gemtrade_data.marketdata.clock import VIETNAM_TZ

TRADING_DATE = datetime.date(2030, 6, 20)
RUN_NOW = datetime.datetime(2030, 6, 20, 16, 5, tzinfo=VIETNAM_TZ)
EXPIRES_FUTURE = datetime.datetime(2030, 12, 31, 17, 0, tzinfo=VIETNAM_TZ)
CREATED_AT = datetime.datetime(2030, 6, 1, 9, 0, tzinfo=VIETNAM_TZ)

SYMBOLS = ("S7DA", "S7DB", "S7DC", "S7DD", "S7DE", "S7DF")


@pytest.fixture
def alert_user(db_conn: psycopg.Connection) -> Iterator[str]:
    user_id = str(uuid.uuid4())
    email = f"alerts-daily-{user_id}@example.com"
    db_conn.execute(
        "INSERT INTO users"
        " (id, email, password_hash, nickname, terms_accepted_at, email_verified_at)"
        " VALUES (%s, %s, 'hash', %s, %s, %s)",
        (user_id, email, f"s7d-{user_id[:8]}", CREATED_AT, CREATED_AT),
    )
    db_conn.commit()
    try:
        yield user_id
    finally:
        db_conn.rollback()
        db_conn.execute("DELETE FROM users WHERE id = %s", (user_id,))
        db_conn.execute("DELETE FROM ohlcv_1m WHERE symbol = ANY(%s)", (list(SYMBOLS),))
        db_conn.execute("DELETE FROM ohlcv_1d WHERE symbol = ANY(%s)", (list(SYMBOLS),))
        db_conn.execute("DELETE FROM trading_calendar WHERE date = %s", (TRADING_DATE,))
        db_conn.execute("DELETE FROM instruments WHERE symbol = ANY(%s)", (list(SYMBOLS),))
        db_conn.commit()


def _seed_stock(conn: psycopg.Connection, symbol: str, *, status: str = "listed") -> None:
    upsert_instruments(conn, [InstrumentInfo(symbol, "HOSE", f"{symbol} Corp", "stock", 0)])
    if status != "listed":
        conn.execute("UPDATE instruments SET status = %s WHERE symbol = %s", (status, symbol))
    conn.commit()


def _insert_alert(
    conn: psycopg.Connection,
    user_id: str,
    symbol: str,
    condition: dict[str, object],
    *,
    timeframe: str = "1D",
    mode: str = "every_bar",
    status: str = "active",
    expires_at: datetime.datetime = EXPIRES_FUTURE,
    note: str | None = None,
) -> str:
    alert_id = str(uuid.uuid4())
    conn.execute(
        """
        INSERT INTO alerts (
            id, user_id, symbol, timeframe, condition, mode,
            cooldown_sec, tick_price, status, note, expires_at, created_at, updated_at
        )
        VALUES (%s, %s, %s, %s, %s::jsonb, %s, 300, false, %s, %s, %s, %s, %s)
        """,
        (
            alert_id,
            user_id,
            symbol,
            timeframe,
            json.dumps(condition),
            mode,
            status,
            note,
            expires_at,
            CREATED_AT,
            CREATED_AT,
        ),
    )
    conn.commit()
    return alert_id


def _sma_cross_condition() -> dict[str, object]:
    return {
        "all": [
            {
                "left": {"kind": "indicator", "params": {"id": "sma", "n": 20}},
                "op": "crosses_above",
                "right": {"kind": "indicator", "params": {"id": "sma", "n": 50}},
            }
        ]
    }


def _price_gte_condition(threshold: int) -> dict[str, object]:
    return {
        "all": [
            {
                "left": {"kind": "price"},
                "op": ">=",
                "right": {"kind": "const", "value": threshold},
            }
        ]
    }


def _sma_cross_bars(symbol: str, end_date: datetime.date) -> list[DailyBar]:
    """60 daily bars: flat 10_000 for 59 days (SMA20 == SMA50), jump to 20_000 on end_date."""
    total = 60
    bars: list[DailyBar] = []
    for idx in range(total):
        day = end_date - datetime.timedelta(days=total - 1 - idx)
        price = 20_000 if idx == total - 1 else 10_000
        bars.append(DailyBar(symbol, day, price, price, price, price, 1000, "test"))
    return bars


@pytest.mark.db
def test_sma20_crosses_above_sma50_on_closing_day_fires_once(
    db_conn: psycopg.Connection, alert_user: str
) -> None:
    """AT-S7-08: 1D SMA(20) crosses above SMA(50) on closing day fires once and notifies user."""
    symbol = "S7DA"
    _seed_stock(db_conn, symbol)
    upsert_daily_bars(db_conn, _sma_cross_bars(symbol, TRADING_DATE))
    db_conn.commit()
    alert_id = _insert_alert(
        db_conn, alert_user, symbol, _sma_cross_condition(), mode="once", note="golden cross"
    )
    published: list[tuple[str, str, str]] = []

    report = evaluate_daily_alerts(
        db_conn,
        trading_date=TRADING_DATE,
        now=RUN_NOW,
        store=PgAlertStore(lambda: db_conn),
        publish=lambda uid, nid, ntype: published.append((uid, nid, ntype)),
    )

    assert report == AlertRunReport(alerts=1, fired=1, skipped_missing_bar=[])
    expected_bar_ts = datetime.datetime(2030, 6, 20, 0, 0, tzinfo=VIETNAM_TZ)
    events = db_conn.execute(
        "SELECT bar_ts, payload FROM alert_events WHERE alert_id = %s", (alert_id,)
    ).fetchall()
    assert len(events) == 1
    assert events[0][0] == expected_bar_ts
    assert events[0][1]["alertId"] == alert_id
    assert events[0][1]["symbol"] == symbol
    assert events[0][1]["timeframe"] == "1D"
    assert events[0][1]["close"] == 20_000
    assert events[0][1]["note"] == "golden cross"

    notifs = db_conn.execute(
        "SELECT id, type FROM notifications WHERE user_id = %s", (alert_user,)
    ).fetchall()
    assert len(notifs) == 1
    assert notifs[0][1] == "alert_fired"
    assert published == [(alert_user, str(notifs[0][0]), "alert_fired")]

    status_row = db_conn.execute("SELECT status FROM alerts WHERE id = %s", (alert_id,)).fetchone()
    assert status_row == ("fired",)


@pytest.mark.db
def test_rerunning_same_date_fires_nothing_new(
    db_conn: psycopg.Connection, alert_user: str
) -> None:
    symbol = "S7DB"
    _seed_stock(db_conn, symbol)
    upsert_daily_bars(db_conn, _sma_cross_bars(symbol, TRADING_DATE))
    db_conn.commit()
    alert_id = _insert_alert(db_conn, alert_user, symbol, _sma_cross_condition(), mode="every_bar")
    store = PgAlertStore(lambda: db_conn)

    first = evaluate_daily_alerts(db_conn, trading_date=TRADING_DATE, now=RUN_NOW, store=store)
    second = evaluate_daily_alerts(db_conn, trading_date=TRADING_DATE, now=RUN_NOW, store=store)

    assert first.fired == 1
    assert second.fired == 0
    event_count = db_conn.execute(
        "SELECT count(*) FROM alert_events WHERE alert_id = %s", (alert_id,)
    ).fetchone()
    notif_count = db_conn.execute(
        "SELECT count(*) FROM notifications WHERE user_id = %s", (alert_user,)
    ).fetchone()
    assert event_count == (1,)
    assert notif_count == (1,)


class _FailOnSecondFiringStore:
    """Wraps PgAlertStore and raises on the 2nd record_firing call to simulate a mid-run crash."""

    def __init__(self, inner: PgAlertStore) -> None:
        self._inner = inner
        self._calls = 0

    def load_active(self, timeframe: str) -> list[AlertRow]:
        return self._inner.load_active(timeframe)

    def load_one(self, alert_id: str) -> AlertRow | None:
        return self._inner.load_one(alert_id)

    def load_recent_bars_1m(
        self, symbols: Sequence[str], limit: int = 600
    ) -> dict[str, list[BarInput]]:
        return self._inner.load_recent_bars_1m(symbols, limit=limit)

    def record_firing(
        self, firing: Firing, *, now: datetime.datetime, fires_once: bool
    ) -> FiringOutcome:
        self._calls += 1
        if self._calls == 2:
            raise RuntimeError("simulated crash after first alert")
        return self._inner.record_firing(firing, now=now, fires_once=fires_once)


@pytest.mark.db
def test_crash_after_first_alert_then_rerun_fires_each_once(
    db_conn: psycopg.Connection, alert_user: str
) -> None:
    symbol = "S7DC"
    _seed_stock(db_conn, symbol)
    upsert_daily_bars(
        db_conn,
        [
            DailyBar(
                symbol,
                TRADING_DATE - datetime.timedelta(days=1),
                10_000,
                10_000,
                10_000,
                10_000,
                500,
                "test",
            ),
            DailyBar(symbol, TRADING_DATE, 15_000, 15_000, 15_000, 15_000, 800, "test"),
        ],
    )
    db_conn.commit()
    alert_a = _insert_alert(
        db_conn, alert_user, symbol, _price_gte_condition(12_000), mode="every_bar"
    )
    alert_b = _insert_alert(
        db_conn, alert_user, symbol, _price_gte_condition(14_000), mode="every_bar"
    )
    real_store = PgAlertStore(lambda: db_conn)
    flaky_store = _FailOnSecondFiringStore(real_store)

    with pytest.raises(RuntimeError, match="simulated crash after first alert"):
        evaluate_daily_alerts(db_conn, trading_date=TRADING_DATE, now=RUN_NOW, store=flaky_store)

    rerun = evaluate_daily_alerts(db_conn, trading_date=TRADING_DATE, now=RUN_NOW, store=real_store)
    assert rerun.fired == 1

    for alert_id in (alert_a, alert_b):
        count = db_conn.execute(
            "SELECT count(*) FROM alert_events WHERE alert_id = %s", (alert_id,)
        ).fetchone()
        assert count == (1,)
    notif_count = db_conn.execute(
        "SELECT count(*) FROM notifications WHERE user_id = %s AND type = 'alert_fired'",
        (alert_user,),
    ).fetchone()
    assert notif_count == (2,)


@pytest.mark.db
def test_symbol_without_bar_on_date_is_skipped_and_reported(
    db_conn: psycopg.Connection, alert_user: str, caplog: pytest.LogCaptureFixture
) -> None:
    symbol = "S7DD"
    _seed_stock(db_conn, symbol)
    # Bar exists on the previous day with close >= threshold, but NO bar on TRADING_DATE.
    upsert_daily_bars(
        db_conn,
        [
            DailyBar(
                symbol,
                TRADING_DATE - datetime.timedelta(days=1),
                20_000,
                20_000,
                20_000,
                20_000,
                1000,
                "test",
            )
        ],
    )
    db_conn.commit()
    alert_id = _insert_alert(db_conn, alert_user, symbol, _price_gte_condition(10_000))

    with caplog.at_level(logging.WARNING):
        report = evaluate_daily_alerts(
            db_conn,
            trading_date=TRADING_DATE,
            now=RUN_NOW,
            store=PgAlertStore(lambda: db_conn),
        )

    assert report == AlertRunReport(alerts=1, fired=0, skipped_missing_bar=[symbol])
    assert any(symbol in record.message for record in caplog.records)
    count = db_conn.execute(
        "SELECT count(*) FROM alert_events WHERE alert_id = %s", (alert_id,)
    ).fetchone()
    assert count == (0,)


@pytest.mark.db
def test_housekeeping_expired_alert_becomes_expired_with_one_notification(
    db_conn: psycopg.Connection, alert_user: str
) -> None:
    symbol = "S7DE"
    _seed_stock(db_conn, symbol)
    expired_id = _insert_alert(
        db_conn,
        alert_user,
        symbol,
        _price_gte_condition(10_000),
        timeframe="1m",
        expires_at=RUN_NOW - datetime.timedelta(minutes=1),
    )
    active_id = _insert_alert(
        db_conn,
        alert_user,
        symbol,
        _price_gte_condition(10_000),
        timeframe="1D",
        expires_at=RUN_NOW + datetime.timedelta(days=1),
    )
    changed: list[tuple[str, str]] = []
    notified: list[tuple[str, str, str]] = []

    first = run_alert_housekeeping(
        db_conn,
        now=RUN_NOW,
        publish=lambda aid, op: changed.append((aid, op)),
        publish_notification=lambda uid, nid, ntype: notified.append((uid, nid, ntype)),
    )

    assert first == HousekeepingReport(expired=1, inactive=0, notifications=1)
    assert changed == [(expired_id, "upsert")]
    assert len(notified) == 1
    assert notified[0][0] == alert_user
    assert notified[0][2] == "alert_expired"

    statuses = dict(
        db_conn.execute(
            "SELECT id::text, status FROM alerts WHERE id = ANY(%s::uuid[])",
            ([expired_id, active_id],),
        ).fetchall()
    )
    assert statuses == {expired_id: "expired", active_id: "active"}

    notif = db_conn.execute(
        "SELECT type, dedupe_key, payload FROM notifications WHERE user_id = %s",
        (alert_user,),
    ).fetchone()
    assert notif is not None
    assert notif[0] == "alert_expired"
    assert notif[1] == f"alert-expired:{expired_id}"
    assert notif[2] == {"alertId": expired_id, "symbol": symbol, "timeframe": "1m"}

    # Rerun is 100% idempotent.
    changed.clear()
    notified.clear()
    second = run_alert_housekeeping(
        db_conn,
        now=RUN_NOW,
        publish=lambda aid, op: changed.append((aid, op)),
        publish_notification=lambda uid, nid, ntype: notified.append((uid, nid, ntype)),
    )
    assert second == HousekeepingReport(expired=0, inactive=0, notifications=0)
    assert changed == []
    assert notified == []


@pytest.mark.db
def test_housekeeping_delisted_instrument_becomes_instrument_inactive(
    db_conn: psycopg.Connection, alert_user: str
) -> None:
    """AT-S7-09: alerts on delisted or expired instruments become instrument_inactive."""
    delisted_sym = "S7DE"
    expired_sym = "S7DF"
    _seed_stock(db_conn, delisted_sym, status="delisted")
    _seed_stock(db_conn, expired_sym, status="expired")
    delisted_alert = _insert_alert(
        db_conn, alert_user, delisted_sym, _price_gte_condition(10_000), status="active"
    )
    expired_inst_alert = _insert_alert(
        db_conn, alert_user, expired_sym, _price_gte_condition(10_000), status="paused"
    )
    changed: list[tuple[str, str]] = []

    report = run_alert_housekeeping(
        db_conn,
        now=RUN_NOW,
        publish=lambda aid, op: changed.append((aid, op)),
    )

    assert report == HousekeepingReport(expired=0, inactive=2, notifications=2)
    assert set(changed) == {(delisted_alert, "upsert"), (expired_inst_alert, "upsert")}

    statuses = dict(
        db_conn.execute(
            "SELECT id::text, status FROM alerts WHERE id = ANY(%s::uuid[])",
            ([delisted_alert, expired_inst_alert],),
        ).fetchall()
    )
    assert statuses == {
        delisted_alert: "instrument_inactive",
        expired_inst_alert: "instrument_inactive",
    }

    notifs = {
        row[1]: (row[0], row[2])
        for row in db_conn.execute(
            "SELECT type, dedupe_key, payload FROM notifications WHERE user_id = %s",
            (alert_user,),
        ).fetchall()
    }
    assert notifs[f"alert-disabled:{delisted_alert}"] == (
        "alert_disabled",
        {"alertId": delisted_alert, "symbol": delisted_sym, "instrumentStatus": "delisted"},
    )
    assert notifs[f"alert-disabled:{expired_inst_alert}"] == (
        "alert_disabled",
        {"alertId": expired_inst_alert, "symbol": expired_sym, "instrumentStatus": "expired"},
    )

    # Rerun is idempotent.
    changed.clear()
    second = run_alert_housekeeping(
        db_conn,
        now=RUN_NOW,
        publish=lambda aid, op: changed.append((aid, op)),
    )
    assert second == HousekeepingReport(expired=0, inactive=0, notifications=0)
    assert changed == []


@pytest.mark.db
def test_1d_alert_on_futures_contract_uses_bar_from_futures_daily_bars(
    db_conn: psycopg.Connection, alert_user: str
) -> None:
    """Review Focus 7: futures_daily_bars aggregates ohlcv_1m -> ohlcv_1d, then 1D alert fires."""
    future_sym = "S7DF"
    upsert_instruments(
        db_conn, [InstrumentInfo(future_sym, "HNX", "VN30 Future Test", "future", 1)]
    )
    db_conn.execute(
        "INSERT INTO trading_calendar (market, date, is_trading_day, source) "
        "VALUES ('vn', %s, true, 'test') "
        "ON CONFLICT (market, date) DO UPDATE SET is_trading_day = EXCLUDED.is_trading_day",
        (TRADING_DATE,),
    )
    db_conn.execute(
        """
        INSERT INTO ohlcv_1m (symbol, ts, open, high, low, close, volume)
        VALUES (%s, %s, %s, %s, %s, %s, %s),
               (%s, %s, %s, %s, %s, %s, %s)
        """,
        (
            future_sym,
            datetime.datetime.combine(TRADING_DATE, datetime.time(9, 15), tzinfo=VIETNAM_TZ),
            12_900,
            13_050,
            12_880,
            13_000,
            120,
            future_sym,
            datetime.datetime.combine(TRADING_DATE, datetime.time(14, 45), tzinfo=VIETNAM_TZ),
            13_000,
            13_150,
            12_980,
            13_120,
            230,
        ),
    )
    db_conn.commit()

    futures_report = build_futures_daily_bars(db_conn, trading_date=TRADING_DATE)
    assert futures_report.rows >= 1

    alert_id = _insert_alert(db_conn, alert_user, future_sym, _price_gte_condition(13_100))
    report = evaluate_daily_alerts(
        db_conn,
        trading_date=TRADING_DATE,
        now=RUN_NOW,
        store=PgAlertStore(lambda: db_conn),
    )

    assert report == AlertRunReport(alerts=1, fired=1, skipped_missing_bar=[])
    event = db_conn.execute(
        "SELECT payload FROM alert_events WHERE alert_id = %s", (alert_id,)
    ).fetchone()
    assert event is not None
    assert event[0]["close"] == 13_120
    assert event[0]["volume"] == 350


@pytest.mark.db
def test_housekeeping_expires_a_paused_alert_past_its_expiry(
    db_conn: psycopg.Connection, alert_user: str
) -> None:
    symbol = "S7DE"
    _seed_stock(db_conn, symbol)
    paused_id = _insert_alert(
        db_conn,
        alert_user,
        symbol,
        _price_gte_condition(10_000),
        status="paused",
        expires_at=RUN_NOW - datetime.timedelta(minutes=1),
    )
    notified: list[tuple[str, str, str]] = []

    report = run_alert_housekeeping(
        db_conn,
        now=RUN_NOW,
        publish=lambda _aid, _op: None,
        publish_notification=lambda uid, nid, ntype: notified.append((uid, nid, ntype)),
    )

    assert report == HousekeepingReport(expired=1, inactive=0, notifications=1)
    status = db_conn.execute("SELECT status FROM alerts WHERE id = %s", (paused_id,)).fetchone()
    assert status == ("expired",)
    assert [ntype for _uid, _nid, ntype in notified] == ["alert_expired"]


@pytest.mark.db
def test_price_crosses_above_ema_200_on_1d_fires(
    db_conn: psycopg.Connection, alert_user: str
) -> None:
    """EMA(200) warms up over 600 bars, so the cross needs at least 602 of them."""
    symbol = "S7DF"
    _seed_stock(db_conn, symbol)
    total = 700
    bars = [
        DailyBar(
            symbol,
            TRADING_DATE - datetime.timedelta(days=total - 1 - idx),
            *([20_000] * 4 if idx == total - 1 else [10_000] * 4),
            1000,
            "test",
        )
        for idx in range(total)
    ]
    upsert_daily_bars(db_conn, bars)
    db_conn.commit()
    condition = {
        "all": [
            {
                "left": {"kind": "price"},
                "op": "crosses_above",
                "right": {"kind": "indicator", "params": {"id": "ema", "n": 200}},
            }
        ]
    }
    _insert_alert(db_conn, alert_user, symbol, condition, mode="once")

    report = evaluate_daily_alerts(
        db_conn, trading_date=TRADING_DATE, now=RUN_NOW, store=PgAlertStore(lambda: db_conn)
    )

    assert report.fired == 1

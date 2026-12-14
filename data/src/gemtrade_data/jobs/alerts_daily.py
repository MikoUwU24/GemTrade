"""Daily (1D) alert evaluation and preopen alert housekeeping jobs (P5.3, BR-64, BR-66)."""

from __future__ import annotations

import datetime
import json
import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import psycopg

from gemtrade_data.alerts.evaluator import evaluate_condition
from gemtrade_data.alerts.firing_policy import may_fire
from gemtrade_data.alerts.indicator_bank import IndicatorBank
from gemtrade_data.alerts.model import AlertState, BarInput
from gemtrade_data.alerts.store import AlertRow, AlertStore, Firing
from gemtrade_data.contracts import ALERTS_CHANGED_CHANNEL
from gemtrade_data.contracts._generated import (
    AlertChangeEvent,
    AlertChangeOp,
    Condition,
    IndicatorOperand,
    IndicatorParams,
)
from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.indicators.compute import warmup_bars
from gemtrade_data.marketdata.clock import VIETNAM_TZ

logger = logging.getLogger(__name__)

TIMEFRAME_1D = "1D"
MAX_DAILY_BARS = 600
MIN_DAILY_BARS = 3
WARMUP_MULTIPLIER = 3
MS_PER_SECOND = 1_000

_LOAD_DAILY_BARS_SQL = """
SELECT o.date, o.open, o.high, o.low, o.close, o.volume
FROM ohlcv_1d o
JOIN instruments i ON i.symbol = o.symbol
WHERE o.symbol = %s AND o.date <= %s AND i.market = 'vn'
ORDER BY o.date DESC
LIMIT %s
"""

_EXPIRE_ALERTS_SQL = """
UPDATE alerts a
SET status = 'expired', updated_at = %s
FROM instruments i
WHERE i.symbol = a.symbol
  AND i.market = 'vn'
  AND a.status IN ('active', 'paused')
  AND a.expires_at <= %s
RETURNING a.id, a.user_id, a.symbol, a.timeframe
"""

_DISABLE_INACTIVE_INSTRUMENT_ALERTS_SQL = """
UPDATE alerts a
SET status = 'instrument_inactive', updated_at = %s
FROM instruments i
WHERE i.symbol = a.symbol
  AND i.market = 'vn'
  AND a.status IN ('active', 'paused')
  AND i.status IN ('expired', 'delisted')
RETURNING a.id, a.user_id, a.symbol, i.status
"""

_INSERT_NOTIFICATION_SQL = """
INSERT INTO notifications (user_id, type, payload, dedupe_key, created_at)
VALUES (%s, %s, %s::jsonb, %s, %s)
ON CONFLICT (user_id, dedupe_key) DO NOTHING
RETURNING id
"""


@dataclass(frozen=True, slots=True)
class AlertRunReport:
    alerts: int
    fired: int
    skipped_missing_bar: list[str]


@dataclass(frozen=True, slots=True)
class HousekeepingReport:
    expired: int
    inactive: int
    notifications: int


def _to_ms(moment: datetime.datetime) -> int:
    return int(moment.timestamp() * MS_PER_SECOND)


def _vn_day_start_ms(trading_date: datetime.date) -> int:
    midnight = datetime.datetime(
        trading_date.year, trading_date.month, trading_date.day, 0, 0, tzinfo=VIETNAM_TZ
    )
    return _to_ms(midnight)


def _to_alert_state(row: AlertRow) -> AlertState:
    last_fired_at_ms = _to_ms(row.last_fired_at) if row.last_fired_at is not None else None
    last_fired_bar_ts_ms = (
        _to_ms(row.last_fired_bar_ts) if row.last_fired_bar_ts is not None else None
    )
    fired_ts = row.last_fired_bar_ts or row.last_fired_at
    last_fired_trading_date = (
        fired_ts.astimezone(VIETNAM_TZ).date() if fired_ts is not None else None
    )
    return AlertState(
        id=row.id,
        mode=row.mode,
        cooldown_sec=row.cooldown_sec,
        status=row.status,
        last_fired_at_ms=last_fired_at_ms,
        last_fired_bar_ts_ms=last_fired_bar_ts_ms,
        last_fired_trading_date=last_fired_trading_date,
    )


def _extract_indicators(condition: Condition) -> list[IndicatorParams]:
    params: list[IndicatorParams] = []
    for clause in condition.all:
        for operand in (clause.left.root, clause.right.root):
            if isinstance(operand, IndicatorOperand):
                params.append(operand.params)
    return params


def _indicator_warmup(params: IndicatorParams) -> int:
    dumped = params.model_dump(mode="json")
    indicator_id = str(dumped.pop("id"))
    numeric = {key: float(value) for key, value in dumped.items()}
    return warmup_bars(indicator_id, numeric)


def _bars_limit_for(alerts: list[AlertRow]) -> int:
    max_warmup = max(
        (
            _indicator_warmup(params)
            for alert in alerts
            for params in _extract_indicators(alert.condition)
        ),
        default=0,
    )
    # A cross needs the previous value too, so warmup + 2 bars is a floor the cap never cuts.
    crossable = max(MIN_DAILY_BARS, max_warmup + 2)
    preferred = max(crossable, WARMUP_MULTIPLIER * max_warmup)
    return max(crossable, min(MAX_DAILY_BARS, preferred))


def _load_daily_bars(
    conn: psycopg.Connection,
    symbol: str,
    trading_date: datetime.date,
    limit: int,
) -> tuple[list[BarInput], datetime.date | None]:
    rows = conn.execute(_LOAD_DAILY_BARS_SQL, (symbol, trading_date, limit)).fetchall()
    if not rows:
        return [], None
    chronological = list(reversed(rows))
    bars: list[BarInput] = []
    prev_close: int | None = None
    last_date: datetime.date | None = None
    for bar_date, open_, high, low, close, volume in chronological:
        close_int = int(close)
        bars.append(
            BarInput(
                start_ms=_vn_day_start_ms(bar_date),
                open=int(open_),
                high=int(high),
                low=int(low),
                close=close_int,
                volume=int(volume),
                reference=prev_close,
            )
        )
        prev_close = close_int
        last_date = bar_date
    return bars, last_date


def _build_bank(alerts: list[AlertRow], bars: list[BarInput]) -> IndicatorBank:
    bank = IndicatorBank()
    for alert in alerts:
        for params in _extract_indicators(alert.condition):
            bank.register(params)
    for bar in bars:
        bank.push(bar)
    return bank


def _build_firing(alert: AlertRow, current: BarInput, bar_ts_ms: int) -> Firing:
    payload: dict[str, object] = {
        "alertId": alert.id,
        "symbol": alert.symbol,
        "timeframe": alert.timeframe,
        "close": current.close,
        "volume": current.volume,
        "barTs": bar_ts_ms,
    }
    if alert.note is not None:
        payload["note"] = alert.note
    return Firing(
        alert_id=alert.id,
        user_id=alert.user_id,
        symbol=alert.symbol,
        bar_ts_ms=bar_ts_ms,
        payload=payload,
        fires_once=alert.mode == "once",
    )


def _safe_publish_notification(
    publish: Callable[[str, str, str], None] | None,
    user_id: str,
    notif_id: str,
    notif_type: str,
) -> None:
    if publish is None:
        return
    try:
        publish(user_id, notif_id, notif_type)
    except Exception:
        logger.warning(
            "failed to publish %s notification %s for user %s",
            notif_type,
            notif_id,
            user_id,
            exc_info=True,
        )


def _safe_publish_alert_changed(
    publish: Callable[[str, str], None],
    alert_id: str,
    op: str,
) -> None:
    try:
        publish(alert_id, op)
    except Exception:
        logger.warning(
            "failed to publish %s (%s) to %s",
            alert_id,
            op,
            ALERTS_CHANGED_CHANNEL,
            exc_info=True,
        )


def evaluate_daily_alerts(
    conn: psycopg.Connection,
    *,
    trading_date: datetime.date,
    now: datetime.datetime,
    store: AlertStore,
    publish: Callable[[str, str, str], None] | None = None,
) -> AlertRunReport:
    """Evaluate all active 1D alerts on `trading_date` using the shared evaluator and policy."""
    alerts = [
        alert
        for alert in store.load_active(TIMEFRAME_1D)
        if alert.status == "active" and alert.timeframe == TIMEFRAME_1D
    ]
    by_symbol: dict[str, list[AlertRow]] = {}
    for alert in alerts:
        by_symbol.setdefault(alert.symbol, []).append(alert)

    bar_ts_ms = _vn_day_start_ms(trading_date)
    now_ms = _to_ms(now)
    fired = 0
    skipped_missing_bar: list[str] = []

    for symbol in sorted(by_symbol):
        sym_alerts = by_symbol[symbol]
        bars, last_date = _load_daily_bars(conn, symbol, trading_date, _bars_limit_for(sym_alerts))
        if not bars or last_date != trading_date:
            logger.warning(
                "symbol %s has no 1D bar on %s; skipped %d alert(s)",
                symbol,
                trading_date,
                len(sym_alerts),
            )
            skipped_missing_bar.append(symbol)
            continue

        bank = _build_bank(sym_alerts, bars)
        current = bars[-1]
        previous = bars[-2] if len(bars) >= 2 else None

        for alert in sym_alerts:
            if alert.expires_at <= now:
                continue
            state = _to_alert_state(alert)
            if not may_fire(state, bar_ts_ms=bar_ts_ms, now_ms=now_ms, trading_date=trading_date):
                continue
            if not evaluate_condition(alert.condition, bank, current, previous):
                continue
            firing = _build_firing(alert, current, bar_ts_ms)
            outcome = store.record_firing(firing, now=now, fires_once=firing.fires_once)
            if outcome.status != "recorded":
                continue
            fired += 1
            if outcome.notification_id is not None:
                _safe_publish_notification(
                    publish, alert.user_id, outcome.notification_id, "alert_fired"
                )

    return AlertRunReport(
        alerts=len(alerts),
        fired=fired,
        skipped_missing_bar=skipped_missing_bar,
    )


def run_alert_housekeeping(
    conn: psycopg.Connection,
    *,
    now: datetime.datetime,
    publish: Callable[[str, str], None],
    publish_notification: Callable[[str, str, str], None] | None = None,
) -> HousekeepingReport:
    """Expire due alerts and disable alerts on expired/delisted instruments (BR-64, BR-66)."""
    changed_ids: list[str] = []
    notifications: list[tuple[str, str, str]] = []

    with conn.cursor() as cur:
        cur.execute(_EXPIRE_ALERTS_SQL, (now, now))
        expired_rows = cur.fetchall()
        for raw_id, raw_user_id, raw_symbol, raw_tf in expired_rows:
            alert_id = str(raw_id)
            user_id = str(raw_user_id)
            changed_ids.append(alert_id)
            payload = {
                "alertId": alert_id,
                "symbol": str(raw_symbol),
                "timeframe": str(raw_tf),
            }
            cur.execute(
                _INSERT_NOTIFICATION_SQL,
                (user_id, "alert_expired", json.dumps(payload), f"alert-expired:{alert_id}", now),
            )
            notif_row = cur.fetchone()
            if notif_row is not None:
                notifications.append((user_id, str(notif_row[0]), "alert_expired"))

        cur.execute(_DISABLE_INACTIVE_INSTRUMENT_ALERTS_SQL, (now,))
        inactive_rows = cur.fetchall()
        for raw_id, raw_user_id, raw_symbol, raw_status in inactive_rows:
            alert_id = str(raw_id)
            user_id = str(raw_user_id)
            changed_ids.append(alert_id)
            payload = {
                "alertId": alert_id,
                "symbol": str(raw_symbol),
                "instrumentStatus": str(raw_status),
            }
            cur.execute(
                _INSERT_NOTIFICATION_SQL,
                (user_id, "alert_disabled", json.dumps(payload), f"alert-disabled:{alert_id}", now),
            )
            notif_row = cur.fetchone()
            if notif_row is not None:
                notifications.append((user_id, str(notif_row[0]), "alert_disabled"))

    conn.commit()

    for alert_id in changed_ids:
        _safe_publish_alert_changed(publish, alert_id, "upsert")
    for user_id, notif_id, notif_type in notifications:
        _safe_publish_notification(publish_notification, user_id, notif_id, notif_type)

    return HousekeepingReport(
        expired=len(expired_rows),
        inactive=len(inactive_rows),
        notifications=len(notifications),
    )


def build_user_notifier(valkey: Any) -> Callable[[str, str, str], None]:
    """Return a callback publishing user notification events to `user:{user_id}`."""

    def _publish(user_id: str, notif_id: str, notif_type: str) -> None:
        valkey.publish(
            f"user:{user_id}",
            json.dumps({"evt": "notification", "id": notif_id, "type": notif_type}),
        )

    return _publish


def build_alert_change_publisher(valkey: Any) -> Callable[[str, str], None]:
    """Return a callback publishing alert CRUD/status changes to `alerts:changed`."""

    def _publish(alert_id: str, op: str) -> None:
        event = AlertChangeEvent(id=uuid.UUID(alert_id), op=AlertChangeOp(op))
        valkey.publish(ALERTS_CHANGED_CHANNEL, event.model_dump_json())

    return _publish


def alerts_to_outcome(report: AlertRunReport) -> JobOutcome:
    return JobOutcome(
        rows=report.fired,
        status="success",
        detail={
            "alerts": report.alerts,
            "fired": report.fired,
            "skipped_missing_bar": report.skipped_missing_bar,
        },
    )


def housekeeping_to_outcome(report: HousekeepingReport) -> JobOutcome:
    return JobOutcome(
        rows=report.expired + report.inactive,
        status="success",
        detail={
            "expired": report.expired,
            "inactive": report.inactive,
            "notifications": report.notifications,
        },
    )

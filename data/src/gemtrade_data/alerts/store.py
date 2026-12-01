"""Postgres persistence for alerts, alert events, and firing notifications."""

from __future__ import annotations

import datetime
import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Protocol

import psycopg

from gemtrade_data.alerts.model import BarInput
from gemtrade_data.contracts._generated import Condition
from gemtrade_data.realtime.bars_repo import DEFAULT_RECENT_BARS_LIMIT, load_recent_bars_1m

MS_PER_SECOND = 1_000

_SELECT_ALERT_COLUMNS = """
SELECT
  id, user_id, symbol, timeframe, condition, mode,
  cooldown_sec, tick_price, status, note, expires_at,
  last_fired_at, last_fired_bar_ts
FROM alerts
"""

_LOAD_ACTIVE_SQL = _SELECT_ALERT_COLUMNS + "WHERE status = 'active' AND timeframe = %s"
_LOAD_ONE_SQL = _SELECT_ALERT_COLUMNS + "WHERE id = %s"

_INSERT_EVENT_SQL = """
INSERT INTO alert_events (alert_id, bar_ts, payload, created_at)
VALUES (%s, %s, %s::jsonb, %s)
ON CONFLICT (alert_id, bar_ts) DO NOTHING
RETURNING id
"""

_INSERT_NOTIFICATION_SQL = """
INSERT INTO notifications (user_id, type, payload, dedupe_key, created_at)
VALUES (%s, 'alert_fired', %s::jsonb, %s, %s)
ON CONFLICT (user_id, dedupe_key) DO NOTHING
RETURNING id
"""

_UPDATE_ALERT_FIRED_SQL = """
UPDATE alerts
SET last_fired_at = %s, last_fired_bar_ts = %s, updated_at = %s
WHERE id = %s
"""

_UPDATE_ALERT_FIRED_ONCE_SQL = """
UPDATE alerts
SET last_fired_at = %s, last_fired_bar_ts = %s, status = 'fired', updated_at = %s
WHERE id = %s
"""


@dataclass(frozen=True, slots=True)
class AlertRow:
    """Active or loaded alert row from Postgres."""

    id: str
    user_id: str
    symbol: str
    timeframe: str
    condition: Condition
    mode: str
    cooldown_sec: int
    tick_price: bool
    status: str
    note: str | None
    expires_at: datetime.datetime
    last_fired_at: datetime.datetime | None
    last_fired_bar_ts: datetime.datetime | None


@dataclass(frozen=True, slots=True)
class Firing:
    """An alert firing ready to be persisted and notified."""

    alert_id: str
    user_id: str
    symbol: str
    bar_ts_ms: int
    payload: dict[str, object]
    fires_once: bool


class AlertStore(Protocol):
    def load_active(self, timeframe: str) -> list[AlertRow]: ...

    def load_one(self, alert_id: str) -> AlertRow | None: ...

    def load_recent_bars_1m(
        self, symbols: Sequence[str], limit: int = DEFAULT_RECENT_BARS_LIMIT
    ) -> dict[str, list[BarInput]]: ...

    def record_firing(
        self, firing: Firing, *, now: datetime.datetime, fires_once: bool
    ) -> str | None: ...


def _parse_alert_row(row: tuple[Any, ...]) -> AlertRow:
    raw_condition = json.loads(row[4]) if isinstance(row[4], str) else row[4]
    return AlertRow(
        id=str(row[0]),
        user_id=str(row[1]),
        symbol=str(row[2]),
        timeframe=str(row[3]),
        condition=Condition.model_validate(raw_condition),
        mode=str(row[5]),
        cooldown_sec=int(row[6]),
        tick_price=bool(row[7]),
        status=str(row[8]),
        note=None if row[9] is None else str(row[9]),
        expires_at=row[10],
        last_fired_at=row[11],
        last_fired_bar_ts=row[12],
    )


class PgAlertStore:
    """Postgres-backed AlertStore; reconnects lazily after a broken connection."""

    def __init__(self, connect: Callable[[], psycopg.Connection]) -> None:
        self._connect = connect
        self._conn: psycopg.Connection | None = None

    def load_active(self, timeframe: str) -> list[AlertRow]:
        def _query(conn: psycopg.Connection) -> list[AlertRow]:
            with conn.cursor() as cur:
                cur.execute(_LOAD_ACTIVE_SQL, (timeframe,))
                return [_parse_alert_row(row) for row in cur.fetchall()]

        return self._read(_query)

    def load_one(self, alert_id: str) -> AlertRow | None:
        def _query(conn: psycopg.Connection) -> AlertRow | None:
            with conn.cursor() as cur:
                cur.execute(_LOAD_ONE_SQL, (alert_id,))
                row = cur.fetchone()
                return None if row is None else _parse_alert_row(row)

        return self._read(_query)

    def load_recent_bars_1m(
        self, symbols: Sequence[str], limit: int = DEFAULT_RECENT_BARS_LIMIT
    ) -> dict[str, list[BarInput]]:
        return self._read(lambda conn: load_recent_bars_1m(conn, symbols, limit=limit))

    def record_firing(
        self, firing: Firing, *, now: datetime.datetime, fires_once: bool
    ) -> str | None:
        conn = self._connection()
        bar_ts = datetime.datetime.fromtimestamp(firing.bar_ts_ms / MS_PER_SECOND, tz=datetime.UTC)
        payload_json = json.dumps(firing.payload)
        dedupe_key = f"alert:{firing.alert_id}:{firing.bar_ts_ms}"
        try:
            with conn.cursor() as cur:
                cur.execute(
                    _INSERT_EVENT_SQL,
                    (firing.alert_id, bar_ts, payload_json, now),
                )
                if cur.fetchone() is None:
                    self._discard_transaction(conn)
                    return None

                cur.execute(
                    _INSERT_NOTIFICATION_SQL,
                    (firing.user_id, payload_json, dedupe_key, now),
                )
                notif_row = cur.fetchone()
                notif_id = str(notif_row[0]) if notif_row is not None else None

                update_sql = _UPDATE_ALERT_FIRED_ONCE_SQL if fires_once else _UPDATE_ALERT_FIRED_SQL
                cur.execute(update_sql, (now, bar_ts, now, firing.alert_id))
            conn.commit()
            return notif_id
        except Exception:
            self._discard_transaction(conn)
            raise

    def _read[T](self, query: Callable[[psycopg.Connection], T]) -> T:
        conn = self._connection()
        try:
            return query(conn)
        finally:
            self._discard_transaction(conn)

    def _connection(self) -> psycopg.Connection:
        if self._conn is None or self._conn.closed or self._conn.broken:
            self._conn = self._connect()
        return self._conn

    @staticmethod
    def _discard_transaction(conn: psycopg.Connection) -> None:
        if not conn.closed and not conn.broken:
            conn.rollback()

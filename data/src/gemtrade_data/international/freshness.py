"""Valkey freshness and market health tracking for US delayed/realtime symbols (BR-174..176)."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

import psycopg
import redis

from gemtrade_data.international.symbols import US_MARKET, is_us_symbol

FRESH_TTL_S = 4 * 86_400
LOST_FAILURE_THRESHOLD = 2
DEGRADED_AFTER = timedelta(minutes=30)

FreshnessClass = Literal["realtime", "delayed", "lost"]
MarketStatus = Literal["open", "closed", "degraded"]

_LOAD_SESSION_SQL = """
SELECT opens_at, closes_at
FROM trading_calendar
WHERE market = %s
  AND is_trading_day
  AND opens_at IS NOT NULL
  AND closes_at IS NOT NULL
  AND opens_at <= %s
  AND %s < closes_at
LIMIT 1
"""


@dataclass(frozen=True, slots=True)
class SessionWindow:
    """Active regular trading session bounds in UTC."""

    opens_at: datetime
    closes_at: datetime


SessionLookup = Callable[[str, datetime], SessionWindow | None]


def is_in_session(session: SessionWindow, bar_start: datetime) -> bool:
    """True when a bar starting at `bar_start` belongs to the regular session (B2, B3)."""
    start_utc = bar_start.astimezone(UTC)
    return session.opens_at.astimezone(UTC) <= start_utc < session.closes_at.astimezone(UTC)


def fresh_key(sym: str) -> str:
    return f"fresh:{sym}"


def fresh_fail_key(sym: str) -> str:
    return f"fresh:fail:{sym}"


def market_last_ok_key(market: str) -> str:
    return f"market:{market.lower()}:last_ok"


def market_status_key(market: str) -> str:
    return f"market:{market.lower()}:status"


def _market_of(sym: str) -> str:
    if is_us_symbol(sym):
        return US_MARKET
    raise ValueError(f"cannot determine international market for symbol {sym!r}")


def _format_iso_utc(moment: datetime) -> str:
    utc = moment.astimezone(UTC)
    if utc.microsecond:
        return utc.isoformat().replace("+00:00", "Z")
    return utc.strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_iso_utc(raw: str | bytes | None) -> datetime | None:
    if raw is None:
        return None
    text = raw.decode() if isinstance(raw, bytes) else raw
    if not text:
        return None
    parsed = datetime.fromisoformat(text)
    return parsed.astimezone(UTC) if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def load_market_session(
    conn: psycopg.Connection, market: str, moment: datetime
) -> SessionWindow | None:
    """Return the active regular session window containing `moment`, or None when closed."""
    utc_moment = moment.astimezone(UTC)
    row = conn.execute(_LOAD_SESSION_SQL, (market.lower(), utc_moment, utc_moment)).fetchone()
    if row is None:
        return None
    opens_at, closes_at = row
    return SessionWindow(opens_at=opens_at.astimezone(UTC), closes_at=closes_at.astimezone(UTC))


class Freshness:
    """Tracks per-symbol freshness (`fresh:{sym}`), consecutive failures, and market status."""

    def __init__(
        self,
        valkey: redis.Redis,
        session_window: SessionLookup | None = None,
        *,
        conn: psycopg.Connection | None = None,
        degraded_after: timedelta = DEGRADED_AFTER,
        ttl_s: int = FRESH_TTL_S,
    ) -> None:
        self._valkey = valkey
        if session_window is not None:
            self._session_window: SessionLookup | None = session_window
        elif conn is not None:
            self._session_window = lambda market, moment: load_market_session(conn, market, moment)
        else:
            self._session_window = None
        self._degraded_after = degraded_after
        self._ttl_s = ttl_s

    def _should_advance_last_ok(self, market: str, candidate: datetime) -> bool:
        existing = _parse_iso_utc(self._valkey.get(market_last_ok_key(market)))
        return existing is None or candidate > existing

    def mark_success(
        self,
        sym: str,
        cls: FreshnessClass,
        as_of: datetime,
        *,
        at: datetime | None = None,
    ) -> None:
        """Record a successful price update, clear failure count, and bump `last_ok`."""
        if cls not in ("realtime", "delayed", "lost"):
            raise ValueError(f"invalid freshness class {cls!r}")
        market = _market_of(sym)
        as_of_utc = as_of.astimezone(UTC)
        ok_at = (at if at is not None else as_of).astimezone(UTC)
        advance_ok = self._should_advance_last_ok(market, ok_at)

        pipe = self._valkey.pipeline(transaction=True)
        pipe.hset(fresh_key(sym), mapping={"class": cls, "asOf": _format_iso_utc(as_of_utc)})
        pipe.expire(fresh_key(sym), self._ttl_s)
        pipe.delete(fresh_fail_key(sym))
        if advance_ok:
            pipe.set(market_last_ok_key(market), _format_iso_utc(ok_at))
        pipe.execute()

    def record_poll_ok(self, sym: str, at: datetime) -> None:
        """Record an HTTP-200 poll with no new bars for a symbol that has no bar yet."""
        market = _market_of(sym)
        ok_at = at.astimezone(UTC)
        advance_ok = self._should_advance_last_ok(market, ok_at)

        pipe = self._valkey.pipeline(transaction=True)
        pipe.delete(fresh_fail_key(sym))
        if advance_ok:
            pipe.set(market_last_ok_key(market), _format_iso_utc(ok_at))
        pipe.execute()

    def mark_failure(self, sym: str) -> int:
        """Increment `fresh:fail:{sym}`; set `fresh:{sym}.class = 'lost'` on 2nd failure."""
        count = int(self._valkey.incr(fresh_fail_key(sym)))
        pipe = self._valkey.pipeline(transaction=True)
        pipe.expire(fresh_fail_key(sym), self._ttl_s)
        if count >= LOST_FAILURE_THRESHOLD:
            pipe.hset(fresh_key(sym), "class", "lost")
            pipe.expire(fresh_key(sym), self._ttl_s)
        pipe.execute()
        return count

    def mark_delayed(self, symbols: Sequence[str]) -> None:
        """Downgrade `fresh:{sym}.class` to `'delayed'` while preserving existing `asOf`."""
        unique = list(dict.fromkeys(symbols))
        if not unique:
            return
        pipe = self._valkey.pipeline(transaction=True)
        for sym in unique:
            pipe.hset(fresh_key(sym), "class", "delayed")
            pipe.expire(fresh_key(sym), self._ttl_s)
        pipe.execute()

    def has_recent_ok(self, market: str, now: datetime, opens_at: datetime) -> bool:
        """True when `market:last_ok` is inside the current session and < `degraded_after`."""
        now_utc = now.astimezone(UTC)
        last_ok = _parse_iso_utc(self._valkey.get(market_last_ok_key(market.lower())))
        if last_ok is None or last_ok < opens_at.astimezone(UTC):
            return False
        return (now_utc - last_ok) < self._degraded_after

    def market_status(self, market: str, now: datetime) -> MarketStatus:
        """Evaluate and persist `market:{market}:status` ('open' | 'closed' | 'degraded')."""
        if self._session_window is None:
            raise ValueError("session_window or conn is required to compute market_status")
        market_l = market.lower()
        now_utc = now.astimezone(UTC)
        session = self._session_window(market_l, now_utc)
        if session is None:
            status: MarketStatus = "closed"
        else:
            last_ok = _parse_iso_utc(self._valkey.get(market_last_ok_key(market_l)))
            ref = (
                last_ok
                if (last_ok is not None and last_ok >= session.opens_at)
                else session.opens_at
            )
            status = "degraded" if (now_utc - ref) >= self._degraded_after else "open"
        self._valkey.set(market_status_key(market_l), status)
        return status

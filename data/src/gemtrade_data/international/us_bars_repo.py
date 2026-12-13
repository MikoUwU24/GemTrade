"""Postgres repository for US 15-minute delayed bars (`ohlcv_15m_delayed`) and `latest_prices`."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

import psycopg

from gemtrade_data.international.freshness import SessionWindow, load_market_session
from gemtrade_data.realtime.bars_repo import Bar1mRow, upsert_latest_prices

_LAST_BAR_TIMES_SQL = """
SELECT symbol, max(ts)
FROM ohlcv_15m_delayed
WHERE symbol = ANY(%s)
GROUP BY symbol
"""

_INSERT_DELAYED_BARS_SQL = """
INSERT INTO ohlcv_15m_delayed (symbol, ts, open, high, low, close, volume)
SELECT *
FROM unnest(
  %s::text[],
  %s::timestamptz[],
  %s::bigint[],
  %s::bigint[],
  %s::bigint[],
  %s::bigint[],
  %s::bigint[]
)
ON CONFLICT (symbol, ts) DO NOTHING
RETURNING symbol, ts
"""

_SESSION_SUMMARIES_SQL = """
SELECT
  symbol,
  (array_agg(open ORDER BY ts ASC))[1] AS session_open,
  max(high) AS session_high,
  min(low) AS session_low,
  (array_agg(close ORDER BY ts DESC))[1] AS session_close,
  sum(volume)::bigint AS session_volume,
  max(ts) AS last_ts
FROM ohlcv_15m_delayed
WHERE symbol = ANY(%s)
  AND ts >= %s
  AND ts < %s
GROUP BY symbol
"""


@dataclass(frozen=True, slots=True)
class DelayedBarRow:
    """One row for `ohlcv_15m_delayed` with integer cent prices (`price_scale = 2`)."""

    symbol: str
    ts: datetime
    open: int
    high: int
    low: int
    close: int
    volume: int


@dataclass(frozen=True, slots=True)
class SessionBarSummary:
    """Aggregated regular-session OHLCV summary derived from stored 15m delayed bars."""

    symbol: str
    open: int
    high: int
    low: int
    close: int
    volume: int
    last_ts: datetime


class UsBarsRepo:
    """Repository over `ohlcv_15m_delayed`, `latest_prices`, and US `trading_calendar`.

    Accepts either an existing `conn` (used by test fixtures) or a `connect` factory
    (used by long-lived daemons with `autocommit=True` so `conn.transaction()` commits).
    """

    def __init__(
        self,
        conn: psycopg.Connection | None = None,
        *,
        connect: Callable[[], psycopg.Connection] | None = None,
    ) -> None:
        if conn is None and connect is None:
            raise ValueError("UsBarsRepo requires either `conn` or `connect`")
        self._conn = conn
        self._connect = connect

    def _connection(self) -> psycopg.Connection:
        if self._connect is not None and (
            self._conn is None or self._conn.closed or self._conn.broken
        ):
            self._conn = self._connect()
        assert self._conn is not None
        return self._conn

    def close(self) -> None:
        if self._connect is not None and self._conn is not None and not self._conn.closed:
            self._conn.close()
            self._conn = None

    def session_for(self, market: str, moment: datetime) -> SessionWindow | None:
        """Return the active regular session bounds containing `moment`, or None when closed."""
        return load_market_session(self._connection(), market, moment)

    def last_bar_times(self, symbols: Sequence[str]) -> dict[str, datetime]:
        """Return the latest stored `ts` (UTC) per symbol in `ohlcv_15m_delayed`."""
        unique = list(dict.fromkeys(symbols))
        if not unique:
            return {}
        rows = self._connection().execute(_LAST_BAR_TIMES_SQL, (unique,)).fetchall()
        return {str(sym): ts.astimezone(UTC) for sym, ts in rows}

    def upsert_bars(self, bars: Sequence[DelayedBarRow]) -> list[DelayedBarRow]:
        """Idempotently insert new 15m delayed bars and update `latest_prices`."""
        deduped: dict[tuple[str, datetime], DelayedBarRow] = {}
        for bar in bars:
            utc_ts = bar.ts.astimezone(UTC)
            deduped[(bar.symbol, utc_ts)] = DelayedBarRow(
                symbol=bar.symbol,
                ts=utc_ts,
                open=bar.open,
                high=bar.high,
                low=bar.low,
                close=bar.close,
                volume=bar.volume,
            )
        ordered = [deduped[key] for key in sorted(deduped)]
        if not ordered:
            return []

        symbols = [b.symbol for b in ordered]
        timestamps = [b.ts for b in ordered]
        opens = [b.open for b in ordered]
        highs = [b.high for b in ordered]
        lows = [b.low for b in ordered]
        closes = [b.close for b in ordered]
        volumes = [b.volume for b in ordered]

        conn = self._connection()
        with conn.transaction():
            inserted_rows = conn.execute(
                _INSERT_DELAYED_BARS_SQL,
                (symbols, timestamps, opens, highs, lows, closes, volumes),
            ).fetchall()
            inserted_keys = {(str(sym), ts.astimezone(UTC)) for sym, ts in inserted_rows}
            newly_written = [b for b in ordered if (b.symbol, b.ts) in inserted_keys]
            if newly_written:
                latest_rows = [
                    Bar1mRow(b.symbol, b.ts, b.open, b.high, b.low, b.close, b.volume)
                    for b in newly_written
                ]
                upsert_latest_prices(conn, latest_rows)
        return newly_written

    def session_summaries(
        self, symbols: Sequence[str], opens_at: datetime, closes_at: datetime
    ) -> dict[str, SessionBarSummary]:
        """Return session open/high/low/close/volume/last_ts for symbols with stored bars."""
        unique = list(dict.fromkeys(symbols))
        if not unique:
            return {}
        rows = (
            self._connection()
            .execute(
                _SESSION_SUMMARIES_SQL,
                (unique, opens_at.astimezone(UTC), closes_at.astimezone(UTC)),
            )
            .fetchall()
        )
        return {
            str(sym): SessionBarSummary(
                symbol=str(sym),
                open=int(s_open),
                high=int(s_high),
                low=int(s_low),
                close=int(s_close),
                volume=int(s_vol),
                last_ts=last_ts.astimezone(UTC),
            )
            for sym, s_open, s_high, s_low, s_close, s_vol, last_ts in rows
        }

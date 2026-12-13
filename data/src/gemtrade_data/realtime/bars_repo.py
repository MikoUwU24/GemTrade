from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING

import psycopg

from gemtrade_data.contracts._generated import BarEvent
from gemtrade_data.realtime.bar_builder import Bar1m

if TYPE_CHECKING:
    from gemtrade_data.alerts.model import BarInput

MS_PER_SECOND = 1_000
DEFAULT_RECENT_BARS_LIMIT = 600
BARS_STREAM = "md:bars:1m"
BARS_STREAM_MAXLEN = 1_000_000
JSON_FIELD = "json"


def bar_channel(sym: str) -> str:
    return f"bar:{sym}:1m"


def bar_event(sym: str, bar: Bar1m, *, closed: bool) -> BarEvent:
    return BarEvent.model_validate(
        {"v": 1, "sym": sym, "b": list(bar.as_tuple()), "closed": closed}
    )


_UPSERT_BAR_1M_SQL = """
INSERT INTO ohlcv_1m (symbol, ts, open, high, low, close, volume)
VALUES (%s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (symbol, ts) DO UPDATE SET
  open = EXCLUDED.open,
  high = EXCLUDED.high,
  low = EXCLUDED.low,
  close = EXCLUDED.close,
  volume = EXCLUDED.volume
"""

_UPSERT_LATEST_PRICE_SQL = """
INSERT INTO latest_prices (symbol, close, ts, updated_at)
VALUES (%s, %s, %s, now())
ON CONFLICT (symbol) DO UPDATE SET
  close = EXCLUDED.close,
  ts = EXCLUDED.ts,
  updated_at = now()
WHERE EXCLUDED.ts >= latest_prices.ts
"""

_LOAD_RECENT_BARS_1M_SQL = """
SELECT symbol, ts, open, high, low, close, volume
FROM (
  SELECT
    symbol, ts, open, high, low, close, volume,
    ROW_NUMBER() OVER (PARTITION BY symbol ORDER BY ts DESC) AS rn
  FROM ohlcv_1m
  WHERE symbol = ANY(%s)
) ranked
WHERE rn <= %s
ORDER BY symbol, ts ASC
"""


@dataclass(frozen=True, slots=True)
class Bar1mRow:
    symbol: str
    ts: datetime
    open: int
    high: int
    low: int
    close: int
    volume: int


def upsert_bars_1m(conn: psycopg.Connection, bars: Sequence[Bar1mRow]) -> int:
    """Upsert 1m bars; a re-emitted bar (late tick) overwrites the stored one.

    Uses executemany (pipelined in psycopg 3): the processor flushes a few hundred bars
    per minute at most, so COPY + merge would add complexity for no gain.
    Returns the number of bars written. Caller owns the transaction.
    """
    if not bars:
        return 0
    rows = [(b.symbol, b.ts, b.open, b.high, b.low, b.close, b.volume) for b in bars]
    with conn.cursor() as cur:
        cur.executemany(_UPSERT_BAR_1M_SQL, rows)
    return len(rows)


def upsert_latest_prices(conn: psycopg.Connection, bars: Sequence[Bar1mRow]) -> int:
    """Upsert latest intraday close per symbol, ignoring bars older than what is stored.

    Deduplicates the batch in Python first (keeping the newest ts per symbol) so a single
    batch containing multiple bars for one symbol does not do redundant updates.
    Caller owns the transaction.
    """
    if not bars:
        return 0
    latest: dict[str, Bar1mRow] = {}
    for bar in bars:
        prev = latest.get(bar.symbol)
        if prev is None or bar.ts >= prev.ts:
            latest[bar.symbol] = bar
    rows = [(b.symbol, b.close, b.ts) for b in latest.values()]
    with conn.cursor() as cur:
        cur.executemany(_UPSERT_LATEST_PRICE_SQL, rows)
    return len(rows)


def load_recent_bars_1m(
    conn: psycopg.Connection,
    symbols: Sequence[str],
    limit: int = DEFAULT_RECENT_BARS_LIMIT,
) -> dict[str, list["BarInput"]]:
    """Load up to `limit` most recent 1m bars per symbol in ascending timestamp order."""
    from gemtrade_data.alerts.model import BarInput

    unique_symbols = list(dict.fromkeys(symbols))
    if not unique_symbols or limit <= 0:
        return {}
    result: dict[str, list[BarInput]] = {sym: [] for sym in unique_symbols}
    with conn.cursor() as cur:
        cur.execute(_LOAD_RECENT_BARS_1M_SQL, (unique_symbols, limit))
        for sym, ts, open_, high, low, close, volume in cur.fetchall():
            result[str(sym)].append(
                BarInput(
                    start_ms=int(ts.timestamp() * MS_PER_SECOND),
                    open=int(open_),
                    high=int(high),
                    low=int(low),
                    close=int(close),
                    volume=int(volume),
                )
            )
    return result

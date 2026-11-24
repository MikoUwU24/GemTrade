from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

import psycopg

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

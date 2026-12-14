import datetime
from collections.abc import Collection, Sequence
from typing import cast

import psycopg

from gemtrade_data.domain import AdjustmentEvent, DailyBar, Exchange, InstrumentInfo, InstrumentKind
from gemtrade_data.indicators.compute import OhlcvSeries

# Above this size, COPY into a temp table + one merge beats row-by-row executemany.
BULK_MERGE_THRESHOLD = 1000

_UPSERT_INSTRUMENT_SQL = """
INSERT INTO instruments (symbol, exchange, name, kind, price_scale)
VALUES (%s, %s, %s, %s, %s)
ON CONFLICT (symbol) DO UPDATE SET
  exchange = EXCLUDED.exchange,
  name = EXCLUDED.name,
  kind = EXCLUDED.kind,
  price_scale = EXCLUDED.price_scale,
  updated_at = now()
WHERE instruments.market = 'vn'
"""

_BAR_UPDATE_SET = """
  open = EXCLUDED.open,
  high = EXCLUDED.high,
  low = EXCLUDED.low,
  close = EXCLUDED.close,
  volume = EXCLUDED.volume,
  source = EXCLUDED.source,
  ingested_at = now()
"""

_UPSERT_BAR_SQL = f"""
INSERT INTO ohlcv_1d (symbol, date, open, high, low, close, volume, source)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (symbol, date) DO UPDATE SET {_BAR_UPDATE_SET}
"""

_INSERT_RAW_BAR_SQL = """
INSERT INTO ohlcv_1d_raw (symbol, date, open, high, low, close, volume, source)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (symbol, date) DO NOTHING
"""

_CREATE_STAGING_SQL = """
CREATE TEMP TABLE ohlcv_1d_staging (
  symbol text NOT NULL, date date NOT NULL,
  open bigint NOT NULL, high bigint NOT NULL, low bigint NOT NULL, close bigint NOT NULL,
  volume bigint NOT NULL, source text NOT NULL
) ON COMMIT DROP
"""

_MERGE_STAGING_SQL = f"""
INSERT INTO ohlcv_1d (symbol, date, open, high, low, close, volume, source)
SELECT symbol, date, open, high, low, close, volume, source FROM ohlcv_1d_staging
ON CONFLICT (symbol, date) DO UPDATE SET {_BAR_UPDATE_SET}
"""

_COPY_STAGING_SQL = (
    "COPY ohlcv_1d_staging (symbol, date, open, high, low, close, volume, source) FROM STDIN"
)


def _bar_row(bar: DailyBar) -> tuple[str, datetime.date, int, int, int, int, int, str]:
    return (bar.symbol, bar.date, bar.open, bar.high, bar.low, bar.close, bar.volume, bar.source)


def _reject_duplicate_keys(rows: Sequence[tuple[str, datetime.date, *tuple[object, ...]]]) -> None:
    seen: set[tuple[str, datetime.date]] = set()
    duplicates: set[tuple[str, datetime.date]] = set()
    for symbol, day, *_ in rows:
        key = (symbol, day)
        if key in seen:
            duplicates.add(key)
        seen.add(key)
    if duplicates:
        listed = ", ".join(f"({symbol}, {day})" for symbol, day in sorted(duplicates))
        raise ValueError(
            f"duplicate (symbol, date) bars in one batch: {listed}; "
            "run quality checks to drop duplicates before upserting"
        )


def upsert_instruments(conn: psycopg.Connection, instruments: Sequence[InstrumentInfo]) -> int:
    rows = [(i.symbol, i.exchange, i.name, i.kind, i.price_scale) for i in instruments]
    if not rows:
        return 0
    with conn.cursor() as cur:
        cur.executemany(_UPSERT_INSTRUMENT_SQL, rows)
        return cur.rowcount


def list_instruments(
    conn: psycopg.Connection,
    exchanges: Collection[Exchange] | None = None,
    kinds: Collection[InstrumentKind] | None = None,
) -> list[InstrumentInfo]:
    cur = conn.execute(
        "SELECT symbol, exchange, name, kind, price_scale FROM instruments"
        " WHERE market = 'vn'"
        " AND (%(exchanges)s::text[] IS NULL OR exchange = ANY(%(exchanges)s))"
        " AND (%(kinds)s::text[] IS NULL OR kind = ANY(%(kinds)s))"
        " ORDER BY symbol",
        {
            "exchanges": None if exchanges is None else list(exchanges),
            "kinds": None if kinds is None else list(kinds),
        },
    )
    return [
        InstrumentInfo(
            symbol=symbol,
            exchange=cast(Exchange, exchange),
            name=name,
            kind=cast(InstrumentKind, kind),
            price_scale=price_scale,
        )
        for symbol, exchange, name, kind, price_scale in cur.fetchall()
    ]


def upsert_daily_bars(conn: psycopg.Connection, bars: Sequence[DailyBar]) -> int:
    rows = [_bar_row(bar) for bar in bars]
    _reject_duplicate_keys(rows)
    if not rows:
        return 0
    with conn.cursor() as cur:
        if len(rows) > BULK_MERGE_THRESHOLD:
            cur.execute("DROP TABLE IF EXISTS ohlcv_1d_staging")
            cur.execute(_CREATE_STAGING_SQL)
            with cur.copy(_COPY_STAGING_SQL) as copy:
                for row in rows:
                    copy.write_row(row)
            cur.execute(_MERGE_STAGING_SQL)
        else:
            cur.executemany(_UPSERT_BAR_SQL, rows)
    return len(rows)


def insert_raw_bars(conn: psycopg.Connection, bars: Sequence[DailyBar]) -> int:
    """Insert unadjusted bars, keeping the first value seen per key. Returns rows inserted."""
    rows = [_bar_row(bar) for bar in bars]
    _reject_duplicate_keys(rows)
    inserted = 0
    with conn.cursor() as cur:
        for row in rows:
            cur.execute(_INSERT_RAW_BAR_SQL, row)
            inserted += cur.rowcount
    return inserted


def insert_adjustment_event(conn: psycopg.Connection, event: AdjustmentEvent) -> bool:
    """Record an adjustment; returns False when (symbol, detected_on) already has one."""
    cur = conn.execute(
        """
        INSERT INTO adjustment_events
          (symbol, detected_on, ref_date, old_close, new_close, factor, source)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (symbol, detected_on) DO NOTHING
        """,
        (
            event.symbol,
            event.detected_on,
            event.ref_date,
            event.old_close,
            event.new_close,
            event.factor,
            event.source,
        ),
    )
    return cur.rowcount == 1


def load_closes(
    conn: psycopg.Connection, symbol: str, start: datetime.date, end: datetime.date
) -> dict[datetime.date, int]:
    cur = conn.execute(
        "SELECT date, close FROM ohlcv_1d WHERE symbol = %s AND date BETWEEN %s AND %s",
        (symbol, start, end),
    )
    return {day: close for day, close in cur.fetchall()}


def last_bar_dates(conn: psycopg.Connection) -> dict[str, datetime.date]:
    cur = conn.execute(
        "SELECT o.symbol, max(o.date)"
        " FROM ohlcv_1d o"
        " JOIN instruments i ON i.symbol = o.symbol"
        " WHERE i.market = 'vn'"
        " GROUP BY o.symbol"
    )
    return {symbol: last_date for symbol, last_date in cur.fetchall()}


def replace_calendar(
    conn: psycopg.Connection,
    start: datetime.date,
    end: datetime.date,
    trading_days: set[datetime.date],
    source: str,
) -> int:
    day_count = (end - start).days + 1
    rows = [
        ("vn", day, day in trading_days, source)
        for day in (start + datetime.timedelta(days=offset) for offset in range(day_count))
    ]
    if not rows:
        return 0
    with conn.cursor() as cur:
        cur.executemany(
            """
            INSERT INTO trading_calendar (market, date, is_trading_day, source)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (market, date) DO UPDATE SET
              is_trading_day = EXCLUDED.is_trading_day, source = EXCLUDED.source
            """,
            rows,
        )
    return len(rows)


def load_trading_days(
    conn: psycopg.Connection, start: datetime.date, end: datetime.date
) -> set[datetime.date]:
    cur = conn.execute(
        "SELECT date FROM trading_calendar"
        " WHERE market = 'vn' AND is_trading_day AND date BETWEEN %s AND %s",
        (start, end),
    )
    return {row[0] for row in cur.fetchall()}


INDICATOR_COLUMNS = (
    "sma20",
    "sma50",
    "sma200",
    "ema12",
    "ema26",
    "rsi14",
    "macd",
    "macd_signal",
    "macd_hist",
    "bb_upper",
    "bb_middle",
    "bb_lower",
    "stoch_k",
    "stoch_d",
    "atr14",
    "volume_ma20",
)
_INDICATOR_INSERT_COLUMNS = ", ".join(("symbol", "date", *INDICATOR_COLUMNS))
_INDICATOR_UPDATE_SET = ", ".join(f"{col} = EXCLUDED.{col}" for col in INDICATOR_COLUMNS)
_INDICATOR_PLACEHOLDERS = ", ".join(["%s"] * (2 + len(INDICATOR_COLUMNS)))

_UPSERT_INDICATORS_SQL = f"""
INSERT INTO indicators_daily ({_INDICATOR_INSERT_COLUMNS})
VALUES ({_INDICATOR_PLACEHOLDERS})
ON CONFLICT (symbol, date) DO UPDATE SET {_INDICATOR_UPDATE_SET}, computed_at = now()
"""

_CREATE_INDICATORS_STAGING_SQL = f"""
CREATE TEMP TABLE indicators_daily_staging (
  symbol text NOT NULL, date date NOT NULL,
  {", ".join(f"{col} double precision" for col in INDICATOR_COLUMNS)}
) ON COMMIT DROP
"""

_MERGE_INDICATORS_STAGING_SQL = f"""
INSERT INTO indicators_daily ({_INDICATOR_INSERT_COLUMNS})
SELECT {_INDICATOR_INSERT_COLUMNS} FROM indicators_daily_staging
ON CONFLICT (symbol, date) DO UPDATE SET {_INDICATOR_UPDATE_SET}, computed_at = now()
"""

_COPY_INDICATORS_STAGING_SQL = (
    f"COPY indicators_daily_staging ({_INDICATOR_INSERT_COLUMNS}) FROM STDIN"
)


def load_daily_series(
    conn: psycopg.Connection, symbol: str
) -> tuple[int, OhlcvSeries, list[datetime.date]]:
    """Load one symbol's bars as real prices (integer / 10^price_scale), oldest first."""
    row = conn.execute(
        "SELECT price_scale FROM instruments WHERE symbol = %s AND market = 'vn'", (symbol,)
    ).fetchone()
    if row is None:
        raise ValueError(f"unknown symbol {symbol!r}; run `gemtrade-data seed-instruments` first")
    price_scale = int(row[0])
    divisor = 10**price_scale
    bars = conn.execute(
        "SELECT date, high, low, close, volume FROM ohlcv_1d WHERE symbol = %s ORDER BY date",
        (symbol,),
    ).fetchall()
    series = OhlcvSeries(
        close=[close / divisor for _, _, _, close, _ in bars],
        high=[high / divisor for _, high, _, _, _ in bars],
        low=[low / divisor for _, _, low, _, _ in bars],
        volume=[float(volume) for _, _, _, _, volume in bars],
    )
    return price_scale, series, [day for day, *_ in bars]


def upsert_indicators_daily(
    conn: psycopg.Connection, rows: Sequence[tuple[str, datetime.date, *tuple[float | None, ...]]]
) -> int:
    _reject_duplicate_keys(rows)
    if not rows:
        return 0
    with conn.cursor() as cur:
        if len(rows) > BULK_MERGE_THRESHOLD:
            cur.execute("DROP TABLE IF EXISTS indicators_daily_staging")
            cur.execute(_CREATE_INDICATORS_STAGING_SQL)
            with cur.copy(_COPY_INDICATORS_STAGING_SQL) as copy:
                for row in rows:
                    copy.write_row(row)
            cur.execute(_MERGE_INDICATORS_STAGING_SQL)
        else:
            cur.executemany(_UPSERT_INDICATORS_SQL, rows)
    return len(rows)

"""Seed US universe instruments and groups from the committed CSV (BR-170, BR-171, BR-173)."""

import csv
import logging
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import psycopg

from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.international.market_seed import seed_market_universe
from gemtrade_data.international.markets import EU_JP_MARKETS
from gemtrade_data.international.symbols import US_MARKET, US_SUFFIX, to_alpaca

_LOGGER = logging.getLogger(__name__)

DEFAULT_US_UNIVERSE_CSV: Path = Path(__file__).resolve().parents[3] / "seeds" / "us_universe.csv"
US_SEED_COLUMNS = ("symbol", "name", "exchange", "sector", "realtime")
US_EXCHANGES = frozenset({"NYSE", "NASDAQ"})
US_UNIVERSE_GROUP = "US_UNIVERSE"
US_REALTIME_GROUP = "US_REALTIME"
US_REALTIME_COUNT = 30
US_INDEX_SYMBOL = "GSPC.US"
US_INDEX_NAME = "S&P 500"
US_PRICE_SCALE = 2
US_CURRENCY = "USD"
# Optional CSV column (BR-171): an empty cell or a missing column means listed. A delisted symbol
# is handled like BR-50: no orders, frozen at its last close, open orders expired nightly.
US_STATUS_COLUMN = "status"
US_LISTED = "listed"
US_DELISTED = "delisted"
US_STATUSES = frozenset({US_LISTED, US_DELISTED})

_UPSERT_US_INSTRUMENT_SQL = """
INSERT INTO instruments
  (symbol, exchange, name, kind, price_scale, status, sector, market, currency)
VALUES (%s, %s, %s, %s, %s, %s, %s, 'us', 'USD')
ON CONFLICT (symbol) DO UPDATE SET
  exchange = EXCLUDED.exchange,
  name = EXCLUDED.name,
  kind = EXCLUDED.kind,
  price_scale = EXCLUDED.price_scale,
  status = EXCLUDED.status,
  currency = EXCLUDED.currency,
  sector = EXCLUDED.sector,
  updated_at = now()
WHERE instruments.market = 'us'
"""

_DELETE_DROPPED_GROUP_MEMBERS_SQL = """
DELETE FROM instrument_groups g
USING instruments i
WHERE i.symbol = g.symbol
  AND i.market = 'us'
  AND g.code = %s
  AND g.symbol <> ALL(%s)
"""

_INSERT_GROUP_MEMBER_SQL = """
INSERT INTO instrument_groups (code, symbol)
VALUES (%s, %s)
ON CONFLICT DO NOTHING
"""


@dataclass(frozen=True, slots=True)
class UsUniverseRow:
    symbol: str
    name: str
    exchange: str
    sector: str
    realtime: bool
    status: str


def _require_cell(raw: dict[str, str | None], column: str, line_num: int) -> str:
    value = raw.get(column)
    if value is None:
        raise ValueError(f"row {line_num}: missing column {column!r}")
    stripped = value.strip()
    if not stripped:
        raise ValueError(f"row {line_num}: column {column!r} must not be empty")
    return stripped


def _parse_status(raw: dict[str, str | None], line_num: int, symbol: str) -> str:
    status = (raw.get(US_STATUS_COLUMN) or "").strip().lower() or US_LISTED
    if status not in US_STATUSES:
        raise ValueError(
            f"row {line_num} ({symbol}): invalid status {status!r}; "
            f"expected one of {sorted(US_STATUSES)} or empty"
        )
    return status


def _parse_us_row(
    line_num: int,
    raw: dict[str, str | None],
    seen: set[str],
) -> UsUniverseRow:
    raw_symbol = _require_cell(raw, "symbol", line_num)
    symbol = raw_symbol.upper()
    if not symbol.endswith(US_SUFFIX):
        raise ValueError(f"row {line_num}: symbol {raw_symbol!r} must carry {US_SUFFIX} suffix")
    # Reuse symbol validator to reject empty roots or malformed dot separators.
    to_alpaca(symbol)
    if symbol == US_INDEX_SYMBOL:
        raise ValueError(f"row {line_num}: index symbol {US_INDEX_SYMBOL} is seeded separately")
    if symbol in seen:
        raise ValueError(f"row {line_num}: duplicate symbol {symbol!r}")
    seen.add(symbol)

    exchange = _require_cell(raw, "exchange", line_num).upper()
    if exchange not in US_EXCHANGES:
        raise ValueError(
            f"row {line_num} ({symbol}): invalid exchange {exchange!r}; "
            f"expected one of {sorted(US_EXCHANGES)}"
        )

    name = _require_cell(raw, "name", line_num)
    sector = _require_cell(raw, "sector", line_num)
    realtime_raw = _require_cell(raw, "realtime", line_num)
    if realtime_raw not in ("0", "1"):
        raise ValueError(
            f"row {line_num} ({symbol}): invalid realtime flag {realtime_raw!r}; "
            "expected '0' or '1'"
        )
    status = _parse_status(raw, line_num, symbol)
    realtime = realtime_raw == "1"
    if realtime and status == US_DELISTED:
        raise ValueError(
            f"row {line_num} ({symbol}): a delisted symbol cannot be realtime; set realtime to 0"
        )
    return UsUniverseRow(
        symbol=symbol,
        name=name,
        exchange=exchange,
        sector=sector,
        realtime=realtime,
        status=status,
    )


def load_us_universe_csv(path: Path = DEFAULT_US_UNIVERSE_CSV) -> list[UsUniverseRow]:
    """Read and strictly validate the US universe seed CSV."""
    if not path.is_file():
        raise FileNotFoundError(f"US universe CSV not found: {path}")

    with path.open(newline="", encoding="utf-8") as handle:
        data_lines = [line for line in handle if line.strip() and not line.lstrip().startswith("#")]

    reader = csv.DictReader(data_lines)
    fieldnames = reader.fieldnames or []
    missing_cols = [col for col in US_SEED_COLUMNS if col not in fieldnames]
    if missing_cols:
        raise ValueError(
            f"US universe CSV {path} is missing column(s) {', '.join(missing_cols)}; "
            f"expected header {','.join(US_SEED_COLUMNS)}"
        )

    seen: set[str] = set()
    rows = [_parse_us_row(idx, raw, seen) for idx, raw in enumerate(reader, start=2)]
    realtime_count = sum(1 for row in rows if row.realtime)
    if realtime_count != US_REALTIME_COUNT:
        raise ValueError(
            f"US universe CSV {path} must have exactly {US_REALTIME_COUNT} realtime=1 rows "
            f"(BR-173), found {realtime_count}"
        )
    return rows


def _upsert_us_instruments(conn: psycopg.Connection, rows: Sequence[UsUniverseRow]) -> int:
    payload: list[tuple[str, str, str, str, int, str, str | None]] = [
        (row.symbol, row.exchange, row.name, "stock", US_PRICE_SCALE, row.status, row.sector)
        for row in rows
    ]
    payload.append(
        (US_INDEX_SYMBOL, "INDEX", US_INDEX_NAME, "index", US_PRICE_SCALE, US_LISTED, None)
    )
    with conn.cursor() as cur:
        cur.executemany(_UPSERT_US_INSTRUMENT_SQL, payload)
    return len(payload)


def _sync_us_group(
    conn: psycopg.Connection,
    code: str,
    symbols: Sequence[str],
) -> tuple[int, int]:
    symbol_list = list(symbols)
    removed = conn.execute(_DELETE_DROPPED_GROUP_MEMBERS_SQL, (code, symbol_list)).rowcount
    with conn.cursor() as cur:
        cur.executemany(_INSERT_GROUP_MEMBER_SQL, [(code, sym) for sym in symbol_list])
    return len(symbol_list), removed


def seed_us_universe(
    conn: psycopg.Connection,
    *,
    csv_path: Path | None = None,
) -> JobOutcome:
    """Upsert US stocks, S&P 500 index, and US_UNIVERSE / US_REALTIME groups in one transaction."""
    path = csv_path or DEFAULT_US_UNIVERSE_CSV
    rows = load_us_universe_csv(path)
    universe_symbols = [row.symbol for row in rows if row.status == US_LISTED]
    realtime_symbols = [row.symbol for row in rows if row.realtime]

    with conn.transaction():
        upserted = _upsert_us_instruments(conn, rows)
        universe_count, removed_universe = _sync_us_group(conn, US_UNIVERSE_GROUP, universe_symbols)
        realtime_count, removed_realtime = _sync_us_group(conn, US_REALTIME_GROUP, realtime_symbols)

    _LOGGER.info(
        "Seeded US universe: stocks=%d index=1 us_universe=%d us_realtime=%d "
        "removed_universe=%d removed_realtime=%d",
        len(rows),
        universe_count,
        realtime_count,
        removed_universe,
        removed_realtime,
    )
    return JobOutcome(
        rows=upserted,
        status="success",
        detail={
            "market": US_MARKET,
            "stocks": len(rows),
            "index": 1,
            "us_universe": universe_count,
            "us_realtime": realtime_count,
            "removed_universe": removed_universe,
            "removed_realtime": removed_realtime,
        },
    )


def seed_international(
    conn: psycopg.Connection,
    *,
    market: str = US_MARKET,
    csv_path: Path | None = None,
) -> JobOutcome:
    """Seed an international market's instrument universe and groups."""
    market_l = market.lower()
    if market_l == US_MARKET:
        return seed_us_universe(conn, csv_path=csv_path)
    if market_l in EU_JP_MARKETS:
        return seed_market_universe(conn, market_l, csv_path)
    raise ValueError(
        f"unsupported international market {market!r}; expected one of us,{','.join(EU_JP_MARKETS)}"
    )

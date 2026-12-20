"""Seed the XETRA, LSE, Euronext Paris and TSE baskets from committed CSVs (F-31, BR-171).

Each CSV holds `symbol,name,exchange,sector,status` (Paris adds `ftt`). Lines starting with `#`
carry the source and access date and are skipped. Market, currency and price scale come from
the market registry (`markets.py`), never from the CSV.
"""

import csv
import logging
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import psycopg

from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.international.markets import (
    EU_JP_MARKETS,
    MarketInfo,
    market_info,
    market_of_symbol,
    quote_units,
)

_LOGGER = logging.getLogger(__name__)

SEEDS_DIR: Path = Path(__file__).resolve().parents[3] / "seeds"
BASE_COLUMNS = ("symbol", "name", "exchange", "sector", "status")
FTT_COLUMN = "ftt"
LISTED = "listed"
DELISTED = "delisted"
STATUSES = frozenset({LISTED, DELISTED})
BOOLEAN_CELLS = {"true": True, "false": False}

# The market whose CSV must carry the French financial transaction tax flag (BR-181).
FTT_MARKETS = frozenset({"paris"})

INDEX_NAMES = {
    "xetra": "DAX",
    "lse": "FTSE 100",
    "paris": "CAC 40",
    "tse": "Nikkei 225",
}

_UPSERT_INSTRUMENT_SQL = """
INSERT INTO instruments
  (symbol, exchange, name, kind, price_scale, status, market, currency, ftt, sector)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (symbol) DO UPDATE SET
  exchange = EXCLUDED.exchange,
  name = EXCLUDED.name,
  kind = EXCLUDED.kind,
  price_scale = EXCLUDED.price_scale,
  status = EXCLUDED.status,
  currency = EXCLUDED.currency,
  ftt = EXCLUDED.ftt,
  sector = EXCLUDED.sector,
  updated_at = now()
WHERE instruments.market = EXCLUDED.market
"""

_DELETE_DROPPED_GROUP_MEMBERS_SQL = """
DELETE FROM instrument_groups g
USING instruments i
WHERE i.symbol = g.symbol
  AND i.market = %s
  AND g.code = %s
  AND g.symbol <> ALL(%s)
"""

_INSERT_GROUP_MEMBER_SQL = """
INSERT INTO instrument_groups (code, symbol)
VALUES (%s, %s)
ON CONFLICT DO NOTHING
"""


@dataclass(frozen=True, slots=True)
class BasketRow:
    symbol: str
    name: str
    exchange: str
    sector: str
    status: str
    ftt: bool


def default_basket_csv(market: str) -> Path:
    return SEEDS_DIR / f"{market}_universe.csv"


def _cell(raw: dict[str, str | None], column: str, line_num: int) -> str:
    value = (raw.get(column) or "").strip()
    if not value:
        raise ValueError(f"row {line_num}: column {column!r} must not be empty")
    return value


def _parse_ftt(raw: dict[str, str | None], line_num: int, *, required: bool) -> bool:
    if not required:
        return False
    value = _cell(raw, FTT_COLUMN, line_num).lower()
    if value not in BOOLEAN_CELLS:
        raise ValueError(f"row {line_num}: ftt must be 'true' or 'false', got {value!r}")
    return BOOLEAN_CELLS[value]


def _parse_row(info: MarketInfo, line_num: int, raw: dict[str, str | None]) -> BasketRow:
    symbol = _cell(raw, "symbol", line_num).upper()
    if market_of_symbol(symbol) != info.market or symbol == info.benchmark_symbol:
        raise ValueError(
            f"row {line_num}: symbol {symbol!r} is not a {info.market} stock; "
            f"expected the .{info.suffix} suffix and not the index {info.benchmark_symbol}"
        )
    exchange = _cell(raw, "exchange", line_num).upper()
    if exchange not in info.exchanges:
        raise ValueError(
            f"row {line_num} ({symbol}): exchange {exchange!r} is not one of {info.exchanges}"
        )
    status = (raw.get("status") or "").strip().lower() or LISTED
    if status not in STATUSES:
        raise ValueError(f"row {line_num} ({symbol}): status must be listed or delisted")
    return BasketRow(
        symbol=symbol,
        name=_cell(raw, "name", line_num),
        exchange=exchange,
        sector=_cell(raw, "sector", line_num),
        status=status,
        ftt=_parse_ftt(raw, line_num, required=info.market in FTT_MARKETS),
    )


def load_basket_csv(market: str, path: Path | None = None) -> list[BasketRow]:
    """Read and strictly validate one market's basket CSV."""
    info = market_info(market)
    csv_path = path or default_basket_csv(market)
    with csv_path.open(newline="", encoding="utf-8") as handle:
        data_lines = [line for line in handle if line.strip() and not line.lstrip().startswith("#")]
    reader = csv.DictReader(data_lines)
    expected = (*BASE_COLUMNS, FTT_COLUMN) if market in FTT_MARKETS else BASE_COLUMNS
    missing = [column for column in expected if column not in (reader.fieldnames or [])]
    if missing:
        raise ValueError(
            f"{csv_path} is missing column(s) {', '.join(missing)}; "
            f"expected header {','.join(expected)}"
        )
    rows = [_parse_row(info, line_num, raw) for line_num, raw in enumerate(reader, start=2)]
    counts = Counter(row.symbol for row in rows)
    duplicates = sorted(symbol for symbol, count in counts.items() if count > 1)
    if duplicates:
        raise ValueError(f"{csv_path} lists symbol(s) more than once: {', '.join(duplicates)}")
    return rows


def _instrument_payload(info: MarketInfo, rows: Sequence[BasketRow]) -> list[tuple[object, ...]]:
    stocks: list[tuple[object, ...]] = [
        (
            row.symbol, row.exchange, row.name, "stock", info.price_scale, row.status,
            info.market, quote_units(row.symbol).currency, row.ftt, row.sector,
        )
        for row in rows
    ]  # fmt: skip
    index = (
        info.benchmark_symbol, "INDEX", INDEX_NAMES[info.market], "index", info.price_scale,
        LISTED, info.market, info.currency, False, None,
    )  # fmt: skip
    return [*stocks, index]


def seed_market_universe(
    conn: psycopg.Connection, market: str, path: Path | None = None
) -> JobOutcome:
    """Upsert one market's stocks and index, and sync its `{MARKET}_UNIVERSE` group (BR-171)."""
    if market not in EU_JP_MARKETS:
        raise ValueError(f"no basket CSV for market {market!r}; expected one of {EU_JP_MARKETS}")
    info = market_info(market)
    rows = load_basket_csv(market, path)
    payload = _instrument_payload(info, rows)
    members = [row.symbol for row in rows if row.status == LISTED]
    with conn.transaction(), conn.cursor() as cur:
        cur.executemany(_UPSERT_INSTRUMENT_SQL, payload)
        removed = cur.execute(
            _DELETE_DROPPED_GROUP_MEMBERS_SQL, (market, info.universe_group, members)
        ).rowcount
        cur.executemany(
            _INSERT_GROUP_MEMBER_SQL, [(info.universe_group, symbol) for symbol in members]
        )
    _LOGGER.info(
        "Seeded %s basket: stocks=%d index=1 group=%d removed=%d",
        market,
        len(rows),
        len(members),
        removed,
    )
    return JobOutcome(
        rows=len(payload),
        status="success",
        detail={
            "market": market,
            "stocks": len(rows),
            "index": 1,
            "universe": len(members),
            "removed_universe": removed,
            "ftt": sum(1 for row in rows if row.ftt),
        },
    )

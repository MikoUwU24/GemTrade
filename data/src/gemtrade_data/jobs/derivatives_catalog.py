import csv
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path

import psycopg

from gemtrade_data.adapters.dnse_catalog import CatalogEntry, DerivativesCatalogSource
from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo, InstrumentKind

CW_DETAILS_COLUMNS = (
    "symbol",
    "underlying",
    "issuer",
    "exercise_price",
    "conversion_ratio",
    "maturity_date",
    "last_trading_date",
)
VN30_GROUP = "VN30"
CW_GROUP_PREFIX = "CW:"
VN30_INDEX_SYMBOL = "VN30"
VN30_MULTIPLIER = 100000
VN30_SIZE = 30
FIRST_YEAR_LETTER_YEAR = 2020
THURSDAY = 3
THIRD_WEEK_START_DAY = 15
_KRX_CODE = re.compile(r"^41I1(?P<year>[A-Z])(?P<month>[1-9ABC])000$")
_MONTH_DIGITS = "123456789ABC"
PRICE_SCALE_BY_KIND: dict[InstrumentKind, int] = {"cw": 0, "future": 1}


class CwDetailsError(ValueError):
    """The manual covered-warrant CSV is malformed or names rows the catalog does not know."""


@dataclass(frozen=True, slots=True)
class FutureDetails:
    underlying_index: str
    contract_month: date
    last_trading_date: date
    multiplier: int


@dataclass(frozen=True, slots=True)
class CwDetailRow:
    line: int
    symbol: str
    underlying: str
    issuer: str
    exercise_price: int
    conversion_ratio: Decimal
    maturity_date: date
    last_trading_date: date


def third_thursday(year: int, month: int) -> date:
    """VN30 futures expire on the third Thursday; DNSE REST leaves finalTradeDate null.

    Exchange holidays that move the date are not modelled.
    """
    day = date(year, month, THIRD_WEEK_START_DAY)
    return day + timedelta(days=(THURSDAY - day.weekday()) % 7)


def futures_contract_month(krx_code: str) -> date:
    match = _KRX_CODE.match(krx_code)
    if match is None:
        raise ValueError(
            f"cannot read the contract month from {krx_code!r}; expected a VN30 futures KRX code "
            "like 41I1GC000 (41I1 + year letter + month 1-9/A/B/C + 000)"
        )
    year = FIRST_YEAR_LETTER_YEAR + ord(match["year"]) - ord("A")
    return date(year, _MONTH_DIGITS.index(match["month"]) + 1, 1)


def future_details_for(krx_code: str) -> FutureDetails:
    month = futures_contract_month(krx_code)
    return FutureDetails(
        underlying_index=VN30_INDEX_SYMBOL,
        contract_month=month,
        last_trading_date=third_thursday(month.year, month.month),
        multiplier=VN30_MULTIPLIER,
    )


def _parse_cw_row(line: int, raw: dict[str, str]) -> CwDetailRow:
    symbol = (raw["symbol"] or "").strip()

    def field(column: str) -> str:
        value = raw[column]
        if value is None:
            raise CwDetailsError(
                f"cw details row {line} ({symbol}): column {column} is missing; "
                "the row has fewer cells than the header"
            )
        return value.strip()

    def parse[T](column: str, convert: Callable[[str], T]) -> T:
        try:
            return convert(field(column))
        except (ValueError, InvalidOperation) as exc:
            raise CwDetailsError(
                f"cw details row {line} ({symbol}): column {column} has invalid value "
                f"{field(column)!r}; fix it in the CSV"
            ) from exc

    return CwDetailRow(
        line=line,
        symbol=symbol,
        underlying=field("underlying"),
        issuer=field("issuer"),
        exercise_price=parse("exercise_price", int),
        conversion_ratio=parse("conversion_ratio", Decimal),
        maturity_date=parse("maturity_date", date.fromisoformat),
        last_trading_date=parse("last_trading_date", date.fromisoformat),
    )


def read_cw_details(path: Path) -> list[CwDetailRow]:
    with path.open(newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        missing = [
            column for column in CW_DETAILS_COLUMNS if column not in (reader.fieldnames or [])
        ]
        if missing:
            raise CwDetailsError(
                f"cw details file {path} is missing column(s) {', '.join(missing)}; "
                f"the header must be {','.join(CW_DETAILS_COLUMNS)}"
            )
        return [
            _parse_cw_row(line, row) for line, row in enumerate(reader, start=2) if row["symbol"]
        ]


def _to_info(entry: CatalogEntry, kind: InstrumentKind) -> InstrumentInfo:
    return InstrumentInfo(entry.symbol, entry.exchange, entry.name, kind, PRICE_SCALE_BY_KIND[kind])


def _existing(conn: psycopg.Connection, symbols: list[str]) -> set[str]:
    rows = conn.execute(
        "SELECT symbol FROM instruments WHERE market = 'vn' AND symbol = ANY(%s)", (symbols,)
    )
    return {row[0] for row in rows}


def _upsert_future_details(conn: psycopg.Connection, futures: list[CatalogEntry]) -> None:
    if futures and not _existing(conn, [VN30_INDEX_SYMBOL]):
        raise ValueError(
            "instrument VN30 (index) is missing; run `gemtrade-data seed-instruments` first"
        )
    rows = []
    for future in futures:
        details = future_details_for(future.symbol)
        rows.append(
            (
                future.symbol,
                details.underlying_index,
                details.contract_month,
                details.last_trading_date,
                details.multiplier,
            )
        )
    with conn.cursor() as cur:
        cur.executemany(
            """
            INSERT INTO future_details
              (symbol, underlying_index, contract_month, last_trading_date, multiplier)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (symbol) DO UPDATE SET
              underlying_index = EXCLUDED.underlying_index,
              contract_month = EXCLUDED.contract_month,
              last_trading_date = EXCLUDED.last_trading_date,
              multiplier = EXCLUDED.multiplier
            """,
            rows,
        )


def _upsert_cw_details(conn: psycopg.Connection, rows: list[CwDetailRow]) -> None:
    known_cw = {
        row[0]
        for row in conn.execute(
            "SELECT symbol FROM instruments WHERE market = 'vn' AND kind = 'cw'"
        )
    }
    known_underlyings = _existing(conn, [row.underlying for row in rows])
    for row in rows:
        if row.symbol not in known_cw:
            raise CwDetailsError(
                f"cw details row {row.line}: symbol {row.symbol} is not a covered warrant in "
                "DNSE's EW list; fix the CSV or rerun after DNSE lists it"
            )
        if row.underlying not in known_underlyings:
            raise CwDetailsError(
                f"cw details row {row.line} ({row.symbol}): underlying {row.underlying} is not in "
                "instruments; run `gemtrade-data seed-instruments` or fix the CSV"
            )
    with conn.cursor() as cur:
        cur.executemany(
            """
            INSERT INTO cw_details (symbol, underlying, issuer, exercise_price,
                                    conversion_ratio, maturity_date, last_trading_date)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (symbol) DO UPDATE SET
              underlying = EXCLUDED.underlying,
              issuer = EXCLUDED.issuer,
              exercise_price = EXCLUDED.exercise_price,
              conversion_ratio = EXCLUDED.conversion_ratio,
              maturity_date = EXCLUDED.maturity_date,
              last_trading_date = EXCLUDED.last_trading_date
            """,
            [
                (
                    r.symbol,
                    r.underlying,
                    r.issuer,
                    r.exercise_price,
                    r.conversion_ratio,
                    r.maturity_date,
                    r.last_trading_date,
                )
                for r in rows
            ],
        )


def _mark_delisted(conn: psycopg.Connection, listed_warrants: list[str]) -> int:
    """Delist only CW that left DNSE's list and have no cw_details row; never delete (BR-12)."""
    if not listed_warrants:
        return 0
    cur = conn.execute(
        """
        UPDATE instruments i SET status = 'delisted', updated_at = now()
        WHERE i.market = 'vn' AND i.kind = 'cw' AND i.status = 'listed' AND i.symbol <> ALL(%s)
          AND NOT EXISTS (SELECT 1 FROM cw_details d WHERE d.symbol = i.symbol)
        """,
        (listed_warrants,),
    )
    return cur.rowcount


def _expire(conn: psycopg.Connection, today: date) -> int:
    expired = 0
    for table in ("cw_details", "future_details"):
        cur = conn.execute(
            f"""
            UPDATE instruments i SET status = 'expired', updated_at = now()
            FROM {table} d
            WHERE d.symbol = i.symbol AND i.market = 'vn'
              AND d.last_trading_date < %s AND i.status <> 'expired'
            """,
            (today,),
        )
        expired += cur.rowcount
    return expired


def seed_derivatives(
    conn: psycopg.Connection,
    catalog: DerivativesCatalogSource,
    *,
    today: date,
    cw_file: Path | None = None,
) -> JobOutcome:
    cw_rows = read_cw_details(cw_file) if cw_file else []
    warrants = catalog.covered_warrants()
    futures = catalog.vn30_futures()
    upsert_instruments(
        conn, [*(_to_info(w, "cw") for w in warrants), *(_to_info(f, "future") for f in futures)]
    )
    listed = [entry.symbol for entry in (*warrants, *futures)]
    conn.execute(
        "UPDATE instruments SET status = 'listed', updated_at = now()"
        " WHERE market = 'vn' AND symbol = ANY(%s) AND status = 'delisted'",
        (listed,),
    )
    _upsert_future_details(conn, futures)
    _upsert_cw_details(conn, cw_rows)
    delisted = _mark_delisted(conn, [w.symbol for w in warrants])
    expired = _expire(conn, today)
    return JobOutcome(
        rows=len(warrants) + len(futures),
        status="success",
        detail={
            "warrants": len(warrants),
            "futures": len(futures),
            "cw_details": len(cw_rows),
            "delisted": delisted,
            "expired": expired,
        },
    )


def seed_groups(conn: psycopg.Connection, catalog: DerivativesCatalogSource) -> JobOutcome:
    constituents = catalog.vn30_constituents()
    if len(set(constituents)) != VN30_SIZE:
        raise ValueError(
            f"DNSE returned {len(set(constituents))} VN30 constituents, expected {VN30_SIZE}; "
            "the VN30 group was left unchanged, retry later or check the DNSE response"
        )
    missing = sorted(set(constituents) - _existing(conn, constituents))
    if missing:
        raise ValueError(
            f"VN30 constituents {missing} are not in instruments; "
            "run `gemtrade-data seed-instruments` first"
        )
    conn.execute(
        "DELETE FROM instrument_groups g USING instruments i"
        " WHERE i.symbol = g.symbol AND i.market = 'vn' AND g.code = %s AND g.symbol <> ALL(%s)",
        (VN30_GROUP, constituents),
    )
    with conn.cursor() as cur:
        cur.executemany(
            "INSERT INTO instrument_groups (code, symbol) VALUES (%s, %s) ON CONFLICT DO NOTHING",
            [(VN30_GROUP, symbol) for symbol in constituents],
        )
    conn.execute(
        "DELETE FROM instrument_groups g USING instruments i"
        " WHERE i.symbol = g.symbol AND i.market = 'vn' AND starts_with(g.code, %s)",
        (CW_GROUP_PREFIX,),
    )
    cw_members = conn.execute(
        "INSERT INTO instrument_groups (code, symbol)"
        " SELECT %s || d.underlying, d.symbol FROM cw_details d"
        " JOIN instruments i ON i.symbol = d.symbol"
        " WHERE i.market = 'vn' AND i.status <> 'expired'",
        (CW_GROUP_PREFIX,),
    ).rowcount
    cw_groups = conn.execute(
        "SELECT count(DISTINCT code) FROM instrument_groups JOIN instruments USING (symbol)"
        " WHERE market = 'vn' AND starts_with(code, %s)",
        (CW_GROUP_PREFIX,),
    ).fetchone()
    return JobOutcome(
        rows=len(constituents) + cw_members,
        status="success",
        detail={
            "vn30": len(constituents),
            "cw_groups": cw_groups[0] if cw_groups else 0,
            "cw_members": cw_members,
        },
    )

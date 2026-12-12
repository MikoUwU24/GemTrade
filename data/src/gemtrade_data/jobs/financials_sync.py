from __future__ import annotations

import json
import logging
import uuid
from collections.abc import Callable, Collection, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Literal

import psycopg
from psycopg.pq import TransactionStatus

from gemtrade_data.adapters.base import (
    RawRecord,
    SourceAuthError,
    SourceSymbolError,
    SourceUnavailable,
)
from gemtrade_data.adapters.ssi_client import SsiFcDataClient
from gemtrade_data.adapters.ssi_source import REPEATED_KEYS, SECURITIES_PATH
from gemtrade_data.adapters.vietcap_financials import (
    VN_TZ,
    FinancialItem,
    FinancialsSource,
    RawProfile,
    RawShareholder,
    RawStatements,
    Section,
)
from gemtrade_data.bronze import BronzeWriter
from gemtrade_data.config import Settings
from gemtrade_data.db.job_runs import JobOutcome, JobStatus, run_job
from gemtrade_data.fundamentals.normalize import (
    ProfileRow,
    StatementRow,
    classify_company,
    latest_period,
    profile_row,
    statement_rows,
)

logger = logging.getLogger(__name__)

JOB_NAME = "sync_financials"
BRONZE_SOURCE = "vietcap"
BRONZE_DATASET = "financials"
DEFAULT_MAX_SYMBOLS = 250
MAX_CONSECUTIVE_FAILURES = 5
EMPTY_COOLDOWN_DAYS = 7
FAILED_COOLDOWN_HOURS = 24
SHARE_MISMATCH_THRESHOLD = 0.01
SECTIONS: tuple[Section, ...] = ("INCOME_STATEMENT", "BALANCE_SHEET", "CASH_FLOW")

SsiSharesLookup = Callable[[str], int | None]
FetchStateStatus = Literal["ok", "empty", "failed"]


def _vn_now() -> datetime:
    return datetime.now(VN_TZ)


def _parse_listed_share(raw: object) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw if raw > 0 else None
    text = str(raw).replace(",", "").strip()
    if not text:
        return None
    try:
        value = int(Decimal(text))
    except (InvalidOperation, ValueError, OverflowError):
        return None
    return value if value > 0 else None


@contextmanager
def open_ssi_shares_lookup(settings: Settings) -> Iterator[SsiSharesLookup | None]:
    """Yield an SSI ListedShare lookup when credentials exist, closing the HTTP client on exit."""
    consumer_id = settings.ssi_consumer_id
    consumer_secret = settings.ssi_consumer_secret
    if not consumer_id or not consumer_secret:
        if bool(consumer_id) != bool(consumer_secret):
            unset_variable = "SSI_CONSUMER_ID" if consumer_secret else "SSI_CONSUMER_SECRET"
            logger.warning("%s is not set; skipping SSI share-count cross-check", unset_variable)
        yield None
        return
    client = SsiFcDataClient(settings.ssi_base_url, consumer_id, consumer_secret)

    def lookup(symbol: str) -> int | None:
        pages = client.get_all_pages(SECURITIES_PATH, {"symbol": symbol})
        for page_item in pages:
            for key in REPEATED_KEYS:
                nested = page_item.get(key)
                if not isinstance(nested, list):
                    continue
                for security in nested:
                    if not isinstance(security, Mapping):
                        continue
                    if str(security.get("Symbol") or "").upper() == symbol.upper():
                        return _parse_listed_share(security.get("ListedShare"))
        return None

    try:
        yield lookup
    finally:
        client.close()


@dataclass(frozen=True, slots=True)
class SyncOptions:
    max_symbols: int = DEFAULT_MAX_SYMBOLS
    symbols: Sequence[str] | None = None
    run_id: str | None = None
    now: Callable[[], datetime] = _vn_now
    ssi_shares: SsiSharesLookup | None = None
    max_consecutive_failures: int = MAX_CONSECUTIVE_FAILURES
    empty_cooldown_days: int = EMPTY_COOLDOWN_DAYS


@dataclass(slots=True)
class _RunAccumulator:
    total_rows: int = 0
    symbols_ok: list[str] = field(default_factory=list)
    symbols_empty: list[str] = field(default_factory=list)
    symbols_failed: list[str] = field(default_factory=list)
    failures: dict[str, str] = field(default_factory=dict)
    share_mismatches: list[dict[str, object]] = field(default_factory=list)
    shareholders_failed: list[str] = field(default_factory=list)
    shareholders_skipped: int = 0
    consecutive_failures: int = 0
    stopped_early: bool = False


def seed_fetch_state(conn: psycopg.Connection) -> None:
    """Ensure every listed stock has a row in financial_fetch_state."""
    conn.execute(
        "INSERT INTO financial_fetch_state (symbol)"
        " SELECT i.symbol"
        " FROM instruments i"
        " WHERE i.market = 'vn'"
        "   AND i.kind = 'stock'"
        "   AND i.status = 'listed'"
        "   AND NOT EXISTS ("
        "     SELECT 1 FROM financial_fetch_state f WHERE f.symbol = i.symbol"
        "   )"
        " ON CONFLICT (symbol) DO NOTHING"
    )


def pick_symbols(
    conn: psycopg.Connection,
    *,
    limit: int,
    now: datetime,
    exclude: Collection[str] = (),
    empty_cooldown_days: int = EMPTY_COOLDOWN_DAYS,
    failed_cooldown_hours: int = FAILED_COOLDOWN_HOURS,
) -> list[str]:
    """Pick up to `limit` listed stocks by priority, locking rows with FOR UPDATE SKIP LOCKED."""
    if limit <= 0:
        return []
    was_idle = conn.info.transaction_status == TransactionStatus.IDLE
    seed_fetch_state(conn)
    if was_idle:
        # Commit seeded rows before taking SKIP LOCKED row locks so concurrent runs do not
        # block on uncommitted INSERT ... ON CONFLICT DO NOTHING.
        conn.commit()

    empty_cutoff = now - timedelta(days=empty_cooldown_days)
    failed_cutoff = now - timedelta(hours=failed_cooldown_hours)
    rows = conn.execute(
        "SELECT f.symbol"
        " FROM financial_fetch_state f"
        " JOIN instruments i ON i.symbol = f.symbol"
        " WHERE i.market = 'vn'"
        "   AND i.kind = 'stock'"
        "   AND i.status = 'listed'"
        "   AND NOT ("
        "     f.status = 'empty'"
        "     AND f.fetched_at IS NOT NULL"
        "     AND f.fetched_at > %s"
        "   )"
        "   AND NOT ("
        "     f.status = 'failed'"
        "     AND f.fetched_at IS NOT NULL"
        "     AND f.fetched_at > %s"
        "   )"
        "   AND NOT (f.symbol = ANY(%s))"
        " ORDER BY"
        "   CASE"
        "     WHEN f.status IS NULL THEN 0"
        "     WHEN f.status = 'failed' THEN 1"
        "     ELSE 2"
        "   END ASC,"
        "   f.fetched_at ASC NULLS FIRST,"
        "   f.symbol ASC"
        " LIMIT %s"
        " FOR UPDATE OF f SKIP LOCKED",
        (empty_cutoff, failed_cutoff, list(exclude), limit),
    ).fetchall()
    return [str(row[0]) for row in rows]


def _upsert_financial_items(conn: psycopg.Connection, items: Sequence[FinancialItem]) -> None:
    if not items:
        return
    with conn.cursor() as cur:
        cur.executemany(
            "INSERT INTO financial_items ("
            "  statement, item_code, title_vi, title_en, level, parent"
            ") VALUES (%s, %s, %s, %s, %s, %s)"
            " ON CONFLICT (statement, item_code) DO UPDATE SET"
            "  title_vi = EXCLUDED.title_vi,"
            "  title_en = EXCLUDED.title_en,"
            "  level = EXCLUDED.level,"
            "  parent = EXCLUDED.parent",
            [
                (
                    item.statement,
                    item.item_code,
                    item.title_vi,
                    item.title_en,
                    item.level,
                    item.parent,
                )
                for item in items
            ],
        )


def _deduplicate_statement_rows(rows: Sequence[StatementRow]) -> list[StatementRow]:
    by_pk: dict[tuple[str, str, int, int, str, str], StatementRow] = {}
    for row in rows:
        key = (
            row.symbol,
            row.period_type,
            row.fiscal_year,
            row.fiscal_quarter,
            row.statement,
            row.item_code,
        )
        by_pk[key] = row
    return list(by_pk.values())


def _upsert_statement_rows(
    conn: psycopg.Connection,
    rows: Sequence[StatementRow],
    ingested_at: datetime,
) -> int:
    unique_rows = _deduplicate_statement_rows(rows)
    if not unique_rows:
        return 0
    with conn.cursor() as cur:
        cur.executemany(
            "INSERT INTO financial_statements ("
            "  symbol, period_type, fiscal_year, fiscal_quarter,"
            "  statement, item_code, value, public_date, source_updated_at, ingested_at"
            ") VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"
            " ON CONFLICT (symbol, period_type, fiscal_year, fiscal_quarter, statement, item_code)"
            " DO UPDATE SET"
            "  value = EXCLUDED.value,"
            "  public_date = EXCLUDED.public_date,"
            "  source_updated_at = EXCLUDED.source_updated_at,"
            "  ingested_at = EXCLUDED.ingested_at",
            [
                (
                    row.symbol,
                    row.period_type,
                    row.fiscal_year,
                    row.fiscal_quarter,
                    row.statement,
                    row.item_code,
                    row.value,
                    row.public_date,
                    row.source_updated_at,
                    ingested_at,
                )
                for row in unique_rows
            ],
        )
    return len(unique_rows)


def _upsert_company_profile(
    conn: psycopg.Connection,
    profile: ProfileRow,
    updated_at: datetime,
) -> None:
    conn.execute(
        "INSERT INTO company_profiles ("
        "  symbol, company_type, issue_shares, name_vi, industry, source, updated_at"
        ") VALUES (%s, %s, %s, %s, %s, %s, %s)"
        " ON CONFLICT (symbol) DO UPDATE SET"
        "  company_type = EXCLUDED.company_type,"
        "  issue_shares = EXCLUDED.issue_shares,"
        "  name_vi = EXCLUDED.name_vi,"
        "  industry = EXCLUDED.industry,"
        "  source = EXCLUDED.source,"
        "  updated_at = EXCLUDED.updated_at",
        (
            profile.symbol,
            profile.company_type,
            profile.issue_shares,
            profile.name_vi,
            profile.industry,
            profile.source,
            updated_at,
        ),
    )


def _update_fetch_state_ok(
    conn: psycopg.Connection,
    symbol: str,
    status: Literal["ok", "empty"],
    fetched_at: datetime,
    latest: str | None,
) -> None:
    conn.execute(
        "UPDATE financial_fetch_state"
        " SET status = %s, fetched_at = %s, latest_period = %s,"
        "     attempts = attempts + 1, error = NULL"
        " WHERE symbol = %s",
        (status, fetched_at, latest, symbol),
    )


def _update_fetch_state_failed(
    conn: psycopg.Connection,
    symbol: str,
    fetched_at: datetime,
    error: str,
) -> None:
    conn.execute(
        "UPDATE financial_fetch_state"
        " SET status = 'failed', fetched_at = %s,"
        "     attempts = attempts + 1, error = %s"
        " WHERE symbol = %s",
        (fetched_at, error, symbol),
    )


def _serialize_statements_fallback(raw: RawStatements) -> str:
    payload = {
        "symbol": raw.symbol,
        "section": raw.section,
        "years": [
            {
                "fiscal_year": p.fiscal_year,
                "fiscal_quarter": p.fiscal_quarter,
                "values": {k: str(v) for k, v in p.values.items()},
            }
            for p in raw.years
        ],
        "quarters": [
            {
                "fiscal_year": p.fiscal_year,
                "fiscal_quarter": p.fiscal_quarter,
                "values": {k: str(v) for k, v in p.values.items()},
            }
            for p in raw.quarters
        ],
    }
    return json.dumps(payload, ensure_ascii=False)


def _serialize_profile_fallback(raw: RawProfile) -> str:
    payload = {
        "symbol": raw.symbol,
        "issue_shares": raw.issue_shares,
        "shares_mkt_cap": raw.shares_mkt_cap,
        "name_vi": raw.name_vi,
        "name_en": raw.name_en,
        "com_type_code": raw.com_type_code,
        "sector": raw.sector,
        "sector_vn": raw.sector_vn,
        "icb_code_lv2": raw.icb_code_lv2,
        "icb_code_lv4": raw.icb_code_lv4,
    }
    return json.dumps(payload, ensure_ascii=False)


def _build_bronze_records(
    symbol: str,
    statements_by_section: dict[Section, RawStatements],
    raw_profile: RawProfile,
) -> list[RawRecord]:
    records: list[RawRecord] = [
        {
            "endpoint": f"/{symbol}/financial-statement?section={section}",
            "body": raw.raw_body or _serialize_statements_fallback(raw),
        }
        for section, raw in statements_by_section.items()
    ]
    records.append(
        {
            "endpoint": f"/{symbol}",
            "body": raw_profile.raw_body or _serialize_profile_fallback(raw_profile),
        }
    )
    return records


def _check_ssi_shares(
    symbol: str,
    vietcap_shares: int | None,
    ssi_shares: SsiSharesLookup | None,
) -> dict[str, object] | None:
    if ssi_shares is None or vietcap_shares is None:
        return None
    try:
        ssi_count = ssi_shares(symbol)
    except (SourceUnavailable, SourceAuthError, SourceSymbolError) as exc:
        logger.warning("SSI share lookup failed for %s: %s", symbol, exc)
        return None
    if ssi_count is None or ssi_count <= 0:
        return None
    diff_ratio = abs(vietcap_shares - ssi_count) / ssi_count
    if diff_ratio <= SHARE_MISMATCH_THRESHOLD:
        return None
    diff_pct = round(diff_ratio * 100.0, 2)
    logger.warning(
        "share count mismatch for %s: vietcap=%d ssi=%d diff=%.2f%%",
        symbol,
        vietcap_shares,
        ssi_count,
        diff_pct,
    )
    return {
        "symbol": symbol,
        "vietcap_shares": vietcap_shares,
        "ssi_shares": ssi_count,
        "diff_pct": diff_pct,
    }


def _lock_explicit_symbol(conn: psycopg.Connection, symbol: str) -> bool:
    row = conn.execute(
        "SELECT f.symbol"
        " FROM financial_fetch_state f"
        " JOIN instruments i ON i.symbol = f.symbol"
        " WHERE f.symbol = %s AND i.market = 'vn' AND i.kind = 'stock' AND i.status = 'listed'"
        " FOR UPDATE OF f SKIP LOCKED",
        (symbol,),
    ).fetchone()
    return row is not None


def _replace_shareholders(
    conn: psycopg.Connection, symbol: str, rows: Sequence[RawShareholder]
) -> None:
    with conn.transaction(), conn.cursor() as cursor:
        cursor.execute("DELETE FROM company_shareholders WHERE symbol = %s", (symbol,))
        cursor.executemany(
            "INSERT INTO company_shareholders"
            " (symbol, owner_name, owner_code, position, quantity, percentage,"
            " owner_type, public_date)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            [
                (
                    symbol,
                    row.owner_name,
                    row.owner_code,
                    row.position,
                    row.quantity,
                    row.percentage,
                    row.owner_type,
                    row.public_date,
                )
                for row in rows
            ],
        )


def _sync_shareholders(
    conn: psycopg.Connection, symbol: str, source: FinancialsSource, acc: _RunAccumulator
) -> None:
    # A bad snapshot must neither remove the last good list nor invalidate committed statements.
    try:
        holders = source.shareholders(symbol)
        _replace_shareholders(conn, symbol, holders)
    except (SourceUnavailable, SourceSymbolError, psycopg.IntegrityError, psycopg.DataError) as exc:
        acc.shareholders_failed.append(symbol)
        logger.warning("shareholders_failed for %s: %s: %s", symbol, type(exc).__name__, exc)
    finally:
        if source.shareholders_skipped:
            logger.warning(
                "shareholders for %s: %d malformed rows skipped",
                symbol,
                source.shareholders_skipped,
            )
        acc.shareholders_skipped += source.shareholders_skipped


def _sync_one_symbol(
    conn: psycopg.Connection,
    symbol: str,
    source: FinancialsSource,
    bronze: BronzeWriter,
    *,
    known_codes: frozenset[str],
    run_id: str,
    options: SyncOptions,
    acc: _RunAccumulator,
) -> None:
    now = options.now()
    try:
        statements_by_section: dict[Section, RawStatements] = {
            section: source.statements(symbol, section) for section in SECTIONS
        }
        raw_profile = source.profile(symbol)
    except SourceSymbolError as exc:
        _update_fetch_state_failed(conn, symbol, now, str(exc))
        conn.commit()
        acc.symbols_failed.append(symbol)
        acc.failures[symbol] = str(exc)
        logger.warning("financials sync symbol error for %s: %s", symbol, exc)
        return
    except SourceUnavailable as exc:
        _update_fetch_state_failed(conn, symbol, now, str(exc))
        conn.commit()
        acc.symbols_failed.append(symbol)
        acc.failures[symbol] = str(exc)
        acc.consecutive_failures += 1
        logger.warning(
            "financials sync failed for %s (%d consecutive): %s",
            symbol,
            acc.consecutive_failures,
            exc,
        )
        return

    acc.consecutive_failures = 0
    vn_date = now.astimezone(VN_TZ).date()
    bronze_records = _build_bronze_records(symbol, statements_by_section, raw_profile)
    bronze.write(BRONZE_SOURCE, BRONZE_DATASET, vn_date, bronze_records, f"{run_id}-{symbol}")

    rows: list[StatementRow] = []
    for section, raw_stmt in statements_by_section.items():
        rows.extend(statement_rows(symbol, section, raw_stmt, known_codes=known_codes))

    company_type = classify_company(statements_by_section["BALANCE_SHEET"])
    profile = profile_row(symbol, raw_profile, company_type)
    latest = latest_period(rows)
    has_any_period = any(
        bool(raw_stmt.years or raw_stmt.quarters) for raw_stmt in statements_by_section.values()
    )
    state_status: Literal["ok", "empty"] = "ok" if (has_any_period and rows) else "empty"

    written = _upsert_statement_rows(conn, rows, now)
    _upsert_company_profile(conn, profile, now)
    _update_fetch_state_ok(conn, symbol, state_status, now, latest)
    conn.commit()

    _sync_shareholders(conn, symbol, source, acc)
    acc.total_rows += written
    if state_status == "empty":
        acc.symbols_empty.append(symbol)
    else:
        acc.symbols_ok.append(symbol)

    mismatch = _check_ssi_shares(symbol, profile.issue_shares, options.ssi_shares)
    if mismatch is not None:
        acc.share_mismatches.append(mismatch)


def _outcome_status(acc: _RunAccumulator) -> JobStatus:
    if acc.stopped_early or acc.shareholders_failed:
        return "partial"
    if acc.symbols_failed:
        if acc.symbols_ok or acc.symbols_empty:
            return "partial"
        return "failed"
    return "success"


def sync_financials(
    conn: psycopg.Connection,
    source: FinancialsSource,
    bronze: BronzeWriter,
    options: SyncOptions,
) -> JobOutcome:
    """Sync Vietcap financial statements and company profiles within a per-run budget."""
    run_id = options.run_id or uuid.uuid4().hex
    partition = options.now().astimezone(VN_TZ).date().isoformat()

    def _run() -> JobOutcome:
        items = source.metrics()
        _upsert_financial_items(conn, items)
        seed_fetch_state(conn)
        conn.commit()
        known_codes = frozenset(item.item_code for item in items)

        acc = _RunAccumulator()
        attempted: set[str] = set()

        if options.symbols is not None:
            targets = list(dict.fromkeys(options.symbols))[: max(0, options.max_symbols)]
            for symbol in targets:
                if not _lock_explicit_symbol(conn, symbol):
                    conn.rollback()
                    logger.warning(
                        "skipping %s: not a listed stock or locked by another run",
                        symbol,
                    )
                    continue
                attempted.add(symbol)
                _sync_one_symbol(
                    conn,
                    symbol,
                    source,
                    bronze,
                    known_codes=known_codes,
                    run_id=run_id,
                    options=options,
                    acc=acc,
                )
                if acc.consecutive_failures >= options.max_consecutive_failures:
                    acc.stopped_early = True
                    break
        else:
            for _ in range(max(0, options.max_symbols)):
                picked = pick_symbols(
                    conn,
                    limit=1,
                    now=options.now(),
                    exclude=attempted,
                    empty_cooldown_days=options.empty_cooldown_days,
                )
                if not picked:
                    conn.rollback()
                    break
                symbol = picked[0]
                attempted.add(symbol)
                _sync_one_symbol(
                    conn,
                    symbol,
                    source,
                    bronze,
                    known_codes=known_codes,
                    run_id=run_id,
                    options=options,
                    acc=acc,
                )
                if acc.consecutive_failures >= options.max_consecutive_failures:
                    acc.stopped_early = True
                    break

        return JobOutcome(
            rows=acc.total_rows,
            status=_outcome_status(acc),
            detail={
                "symbols_ok": len(acc.symbols_ok),
                "symbols_empty": len(acc.symbols_empty),
                "symbols_failed": acc.symbols_failed,
                "failures": acc.failures,
                "stopped_early": acc.stopped_early,
                "ssi_cross_check": "skipped" if options.ssi_shares is None else "enabled",
                "share_mismatches": acc.share_mismatches,
                "shareholders_failed": acc.shareholders_failed,
                "shareholders_skipped": acc.shareholders_skipped,
            },
        )

    return run_job(conn, JOB_NAME, partition, _run)

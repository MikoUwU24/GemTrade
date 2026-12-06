from __future__ import annotations

import logging
import re
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from gemtrade_data.adapters.vietcap_financials import (
    PeriodType,
    RawPeriod,
    RawProfile,
    RawStatements,
    Section,
    StatementKind,
)

logger = logging.getLogger(__name__)

CompanyType = Literal["normal", "bank", "insurance", "securities"]

ITEM_CODE_PATTERN = re.compile(r"^[a-z]+[0-9]+$")
NOTE_ITEM_PREFIX = "no"
UNKNOWN_CODE_LOG_SAMPLE = 10
SOURCE_VIETCAP = "vietcap"
CLASSIFICATION_MIN_NONZERO_FIELDS = 10

SECTION_STATEMENTS: dict[Section, StatementKind] = {
    "INCOME_STATEMENT": "income_statement",
    "BALANCE_SHEET": "balance_sheet",
    "CASH_FLOW": "cash_flow",
}

PREFIX_TO_COMPANY_TYPE: tuple[tuple[str, CompanyType], ...] = (
    ("bsb", "bank"),
    ("bsi", "insurance"),
    ("bss", "securities"),
)


@dataclass(frozen=True, slots=True)
class StatementRow:
    symbol: str
    period_type: PeriodType
    fiscal_year: int
    fiscal_quarter: int
    statement: StatementKind
    item_code: str
    value: Decimal
    public_date: date | None
    source_updated_at: datetime | None


@dataclass(frozen=True, slots=True)
class ProfileRow:
    symbol: str
    company_type: CompanyType
    issue_shares: int | None
    name_vi: str | None
    industry: str | None
    source: str


def _statement_for_item(section: Section, item_code: str) -> StatementKind:
    if item_code.startswith(NOTE_ITEM_PREFIX):
        return "note"
    return SECTION_STATEMENTS[section]


def _is_nonzero_decimal(value: Decimal) -> bool:
    return value.is_finite() and not value.is_zero()


def _count_nonzero_prefix(period: RawPeriod, prefix: str) -> int:
    return sum(
        1
        for item_code, value in period.values.items()
        if ITEM_CODE_PATTERN.match(item_code)
        and item_code.startswith(prefix)
        and _is_nonzero_decimal(value)
    )


def _normalize_optional_text(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


def statement_rows(
    symbol: str,
    section: Section,
    raw: RawStatements,
    *,
    known_codes: Collection[str] | None = None,
) -> list[StatementRow]:
    allowed_codes = frozenset(known_codes) if known_codes is not None else None
    rows: list[StatementRow] = []
    excluded_codes: set[str] = set()
    excluded_cells = 0
    for period in (*raw.years, *raw.quarters):
        for item_code, value in period.values.items():
            if not ITEM_CODE_PATTERN.match(item_code):
                continue
            if not _is_nonzero_decimal(value):
                continue
            if allowed_codes is not None and item_code not in allowed_codes:
                excluded_codes.add(item_code)
                excluded_cells += 1
                continue
            rows.append(
                StatementRow(
                    symbol=symbol,
                    period_type=period.period_type,
                    fiscal_year=period.fiscal_year,
                    fiscal_quarter=period.fiscal_quarter,
                    statement=_statement_for_item(section, item_code),
                    item_code=item_code,
                    value=value,
                    public_date=period.public_date,
                    source_updated_at=period.source_updated_at,
                )
            )
    if excluded_codes:
        sample = sorted(excluded_codes)[:UNKNOWN_CODE_LOG_SAMPLE]
        logger.warning(
            "excluded %d unknown item codes (%d cells) for %s %s: %s",
            len(excluded_codes),
            excluded_cells,
            symbol,
            section,
            ", ".join(sample),
        )
    return rows


def classify_company(balance_sheet: RawStatements) -> CompanyType:
    if not balance_sheet.quarters:
        return "normal"
    latest_quarter = max(
        balance_sheet.quarters,
        key=lambda period: (period.fiscal_year, period.fiscal_quarter),
    )
    prefix_counts = [
        (company_type, _count_nonzero_prefix(latest_quarter, prefix))
        for prefix, company_type in PREFIX_TO_COMPANY_TYPE
    ]
    best_type, best_count = max(prefix_counts, key=lambda pair: pair[1])
    if best_count >= CLASSIFICATION_MIN_NONZERO_FIELDS:
        return best_type
    return "normal"


def profile_row(
    symbol: str,
    raw: RawProfile,
    company_type: CompanyType,
) -> ProfileRow:
    industry = _normalize_optional_text(raw.sector_vn) or _normalize_optional_text(raw.sector)
    return ProfileRow(
        symbol=symbol,
        company_type=company_type,
        issue_shares=raw.issue_shares,
        name_vi=_normalize_optional_text(raw.name_vi),
        industry=industry,
        source=SOURCE_VIETCAP,
    )


def latest_period(rows: Sequence[StatementRow]) -> str | None:
    if not rows:
        return None
    latest = max(rows, key=lambda row: (row.fiscal_year, row.fiscal_quarter))
    if latest.period_type == "year":
        return f"{latest.fiscal_year}Y"
    return f"{latest.fiscal_year}Q{latest.fiscal_quarter}"

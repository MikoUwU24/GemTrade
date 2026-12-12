from __future__ import annotations

import math
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Literal, Protocol
from zoneinfo import ZoneInfo

import httpx

from gemtrade_data.adapters.base import SourceSymbolError, SourceUnavailable

DEFAULT_BASE_URL = "https://trading.vietcap.com.vn/api/iq-insight-service/v1/company"
DEFAULT_MIN_INTERVAL_S = 10.0
METRICS_ANCHOR_SYMBOLS: tuple[str, ...] = ("FPT", "VCB", "BVH", "SSI")
VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")

HTTP_OK_MIN = 200
HTTP_OK_MAX = 299
HTTP_NOT_FOUND = 404
YEAR_LENGTH_REPORT = 5
MAX_QUARTER = 4

Section = Literal["INCOME_STATEMENT", "BALANCE_SHEET", "CASH_FLOW"]
StatementKind = Literal["balance_sheet", "income_statement", "cash_flow", "note"]
PeriodType = Literal["year", "quarter"]

SECTION_TO_STATEMENT: dict[str, StatementKind] = {
    "BALANCE_SHEET": "balance_sheet",
    "INCOME_STATEMENT": "income_statement",
    "CASH_FLOW": "cash_flow",
    "NOTE": "note",
}

PERIOD_METADATA_KEYS: frozenset[str] = frozenset(
    {
        "organCode",
        "ticker",
        "createDate",
        "updateDate",
        "yearReport",
        "lengthReport",
        "publicDate",
    }
)

REQUEST_HEADERS: dict[str, str] = {
    "Accept": "application/json",
    "Accept-Encoding": "gzip",
}


@dataclass(frozen=True, slots=True)
class RawPeriod:
    period_type: PeriodType
    fiscal_year: int
    fiscal_quarter: int
    public_date: date | None
    source_updated_at: datetime | None
    values: dict[str, Decimal]


@dataclass(frozen=True, slots=True)
class RawStatements:
    symbol: str
    section: Section
    statement: StatementKind
    years: list[RawPeriod]
    quarters: list[RawPeriod]
    raw_body: str = ""


@dataclass(frozen=True, slots=True)
class FinancialItem:
    statement: StatementKind
    item_code: str
    title_vi: str
    title_en: str
    level: int
    parent: str | None
    name: str


@dataclass(frozen=True, slots=True)
class RawProfile:
    symbol: str
    issue_shares: int | None
    shares_mkt_cap: int | None
    name_vi: str | None
    name_en: str | None
    com_type_code: str | None
    sector: str | None
    sector_vn: str | None
    icb_code_lv2: str | None
    icb_code_lv4: str | None
    raw_body: str = ""


@dataclass(frozen=True, slots=True)
class RawShareholder:
    owner_name: str
    owner_code: str | None
    position: str | None
    quantity: int
    percentage: Decimal
    owner_type: str | None
    public_date: date


class FinancialsSource(Protocol):
    shareholders_skipped: int

    def shareholders(self, symbol: str) -> list[RawShareholder]: ...

    def statements(self, symbol: str, section: Section) -> RawStatements: ...

    def metrics(self) -> list[FinancialItem]: ...

    def profile(self, symbol: str) -> RawProfile: ...


def _parse_int(raw: object) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw
    if isinstance(raw, float):
        if not math.isfinite(raw):
            return None
        return int(raw)
    if isinstance(raw, str) and raw.strip():
        try:
            return int(Decimal(raw.strip()))
        except (InvalidOperation, ValueError, OverflowError):
            return None
    return None


def _parse_str(raw: object) -> str | None:
    if not isinstance(raw, str):
        return None
    stripped = raw.strip()
    return stripped or None


def _parse_date(raw: object) -> date | None:
    text = _parse_str(raw)
    if text is None:
        return None
    try:
        return datetime.fromisoformat(text).date()
    except ValueError:
        return None


def _parse_datetime(raw: object) -> datetime | None:
    text = _parse_str(raw)
    if text is None:
        return None
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=VN_TZ)


def _parse_shareholder(row: object) -> RawShareholder | None:
    if not isinstance(row, Mapping):
        return None
    owner = _parse_str(row.get("ownerName"))
    public_at = _parse_datetime(row.get("publicDate"))
    if owner is None or public_at is None:
        return None
    try:
        quantity = Decimal(str(row.get("quantity")))
        fraction = Decimal(str(row.get("percentage")))
    except InvalidOperation:
        return None
    if not quantity.is_finite() or not 0 <= quantity <= 2**53 - 1 or quantity % 1:
        return None
    if not fraction.is_finite() or not 0 <= fraction <= 1:
        return None
    return RawShareholder(
        owner_name=owner,
        owner_code=_parse_str(row.get("ownerCode")),
        position=_parse_str(row.get("positionName")),
        quantity=int(quantity),
        percentage=fraction,
        owner_type=_parse_str(row.get("ownerType")),
        public_date=public_at.astimezone(VN_TZ).date(),
    )


def _parse_period(row: Mapping[str, object]) -> RawPeriod:
    fiscal_year = _parse_int(row.get("yearReport"))
    length_report = _parse_int(row.get("lengthReport"))
    if fiscal_year is None or length_report is None:
        raise SourceUnavailable(
            f"Vietcap period missing yearReport/lengthReport: {row.get('yearReport')!r}/"
            f"{row.get('lengthReport')!r}"
        )

    if length_report == YEAR_LENGTH_REPORT:
        period_type: PeriodType = "year"
        fiscal_quarter = 0
    elif 1 <= length_report <= MAX_QUARTER:
        period_type = "quarter"
        fiscal_quarter = length_report
    else:
        raise SourceUnavailable(
            f"Vietcap returned unsupported lengthReport={length_report} for year {fiscal_year}"
        )

    values: dict[str, Decimal] = {}
    for key, raw_value in row.items():
        if key in PERIOD_METADATA_KEYS or raw_value is None or isinstance(raw_value, bool):
            continue
        if isinstance(raw_value, int):
            values[key] = Decimal(raw_value)
        elif isinstance(raw_value, float) and math.isfinite(raw_value):
            values[key] = Decimal(str(raw_value))

    return RawPeriod(
        period_type=period_type,
        fiscal_year=fiscal_year,
        fiscal_quarter=fiscal_quarter,
        public_date=_parse_date(row.get("publicDate")),
        source_updated_at=_parse_datetime(row.get("updateDate")),
        values=values,
    )


def _parse_period_list(raw_rows: object, label: str) -> list[RawPeriod]:
    if raw_rows is None:
        return []
    if not isinstance(raw_rows, list):
        raise SourceUnavailable(f"Vietcap returned non-list {label} field")
    periods: list[RawPeriod] = []
    for row in raw_rows:
        if not isinstance(row, Mapping):
            raise SourceUnavailable(f"Vietcap returned non-object row in {label}")
        periods.append(_parse_period(row))
    return periods


def _parse_metrics_section(statement: StatementKind, raw_rows: object) -> list[FinancialItem]:
    if not isinstance(raw_rows, list):
        raise SourceUnavailable(f"Vietcap metrics section {statement} is not a list")
    items: list[FinancialItem] = []
    for row in raw_rows:
        if not isinstance(row, Mapping):
            raise SourceUnavailable(f"Vietcap metrics row in {statement} is not an object")
        item_code = _parse_str(row.get("field"))
        if item_code is None:
            # Vietcap emits display-only section heading rows with field=null.
            continue
        level = _parse_int(row.get("level"))
        if level is None:
            raise SourceUnavailable(
                f"Vietcap metrics row {item_code!r} missing level in {statement}"
            )
        items.append(
            FinancialItem(
                statement=statement,
                item_code=item_code,
                title_vi=str(row.get("titleVi") or ""),
                title_en=str(row.get("titleEn") or ""),
                level=level,
                parent=_parse_str(row.get("parent")),
                name=str(row.get("name") or ""),
            )
        )
    return items


class VietcapFinancials:
    """Rate-limited HTTP adapter for Vietcap IQ Insight financial statements."""

    def __init__(
        self,
        client: httpx.Client,
        *,
        min_interval_s: float = DEFAULT_MIN_INTERVAL_S,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
        base_url: str = DEFAULT_BASE_URL,
    ) -> None:
        self._client = client
        self._min_interval_s = min_interval_s
        self._clock = clock
        self._sleep = sleep
        self._base_url = base_url.rstrip("/")
        self._last_call_at: float | None = None
        self.shareholders_skipped = 0

    def shareholders(self, symbol: str) -> list[RawShareholder]:
        self.shareholders_skipped = 0
        data, _ = self._get_payload(f"/{symbol}/shareholder")
        if not isinstance(data, list):
            raise SourceUnavailable(f"Vietcap returned invalid shareholder data for {symbol}")
        holders = [holder for row in data if (holder := _parse_shareholder(row)) is not None]
        self.shareholders_skipped = len(data) - len(holders)
        if data and not holders:
            raise SourceUnavailable(f"Vietcap returned no usable shareholder rows for {symbol}")
        return holders

    def statements(self, symbol: str, section: Section) -> RawStatements:
        data, raw_body = self._get_data(
            f"/{symbol}/financial-statement",
            params={"section": section},
        )
        return RawStatements(
            symbol=symbol,
            section=section,
            statement=SECTION_TO_STATEMENT[section],
            years=_parse_period_list(data.get("years"), "years"),
            quarters=_parse_period_list(data.get("quarters"), "quarters"),
            raw_body=raw_body,
        )

    def metrics(self) -> list[FinancialItem]:
        seen: set[tuple[StatementKind, str]] = set()
        items: list[FinancialItem] = []
        for anchor in METRICS_ANCHOR_SYMBOLS:
            data, _ = self._get_data(f"/{anchor}/financial-statement/metrics")
            for api_section, statement in SECTION_TO_STATEMENT.items():
                if api_section not in data:
                    continue
                for item in _parse_metrics_section(statement, data[api_section]):
                    key = (item.statement, item.item_code)
                    if key not in seen:
                        seen.add(key)
                        items.append(item)
        return items

    def profile(self, symbol: str) -> RawProfile:
        data, raw_body = self._get_data(f"/{symbol}")
        return RawProfile(
            symbol=symbol,
            issue_shares=_parse_int(data.get("issueShare")),
            shares_mkt_cap=_parse_int(data.get("numberOfSharesMktCap")),
            name_vi=_parse_str(data.get("viOrganName")),
            name_en=_parse_str(data.get("enOrganName")),
            com_type_code=_parse_str(data.get("comTypeCode")),
            sector=_parse_str(data.get("sector")),
            sector_vn=_parse_str(data.get("sectorVn")),
            icb_code_lv2=_parse_str(data.get("icbCodeLv2")),
            icb_code_lv4=_parse_str(data.get("icbCodeLv4")),
            raw_body=raw_body,
        )

    def _wait_for_interval(self) -> None:
        if self._last_call_at is None:
            return
        elapsed = self._clock() - self._last_call_at
        remaining = self._min_interval_s - elapsed
        if remaining > 0:
            self._sleep(remaining)

    def _get_data(
        self,
        path: str,
        params: Mapping[str, str] | None = None,
    ) -> tuple[Mapping[str, object], str]:
        data, raw = self._get_payload(path, params)
        if not isinstance(data, Mapping):
            raise SourceUnavailable(f"Vietcap returned invalid data envelope for {path}")
        return data, raw

    def _get_payload(
        self, path: str, params: Mapping[str, str] | None = None
    ) -> tuple[object, str]:
        self._wait_for_interval()
        url = f"{self._base_url}{path}"
        try:
            response = self._client.get(
                url,
                params=dict(params) if params is not None else None,
                headers=REQUEST_HEADERS,
            )
        except httpx.HTTPError as exc:
            raise SourceUnavailable(
                f"Vietcap request GET {path} failed ({exc}); check network and retry"
            ) from exc
        finally:
            self._last_call_at = self._clock()

        if response.status_code == HTTP_NOT_FOUND:
            raise SourceSymbolError(f"Vietcap returned HTTP 404 for {path}")

        if not (HTTP_OK_MIN <= response.status_code <= HTTP_OK_MAX):
            raise SourceUnavailable(
                f"Vietcap returned HTTP {response.status_code} for {path}; wait and retry"
            )

        try:
            payload: object = response.json()
        except ValueError as exc:
            raise SourceUnavailable(
                f"Vietcap returned non-JSON payload for {path}; wait and retry"
            ) from exc

        if not isinstance(payload, Mapping):
            raise SourceUnavailable(f"Vietcap returned non-object JSON payload for {path}")

        if payload.get("successful") is not True:
            raise SourceUnavailable(
                f"Vietcap reported unsuccessful response for {path}: {payload.get('msg')!r}"
            )

        data = payload.get("data")
        if data is None or (isinstance(data, Mapping) and len(data) == 0):
            raise SourceSymbolError(f"Vietcap returned empty data envelope for {path}")
        return data, response.text

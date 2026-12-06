from __future__ import annotations

import copy
import logging
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

import httpx
import pytest

from gemtrade_data.adapters.vietcap_financials import (
    RawPeriod,
    RawProfile,
    RawStatements,
    Section,
    VietcapFinancials,
)
from gemtrade_data.fundamentals.normalize import (
    ProfileRow,
    StatementRow,
    classify_company,
    latest_period,
    profile_row,
    statement_rows,
)

FIXTURES_DIR = Path(__file__).parent / "fixtures" / "vietcap"


def _fixture_adapter() -> VietcapFinancials:
    def handle(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        parts = path.removeprefix("/api/iq-insight-service/v1/company/").split("/")
        symbol = parts[0]
        if path.endswith("/financial-statement/metrics"):
            fixture_name = "metrics.json" if symbol == "FPT" else f"{symbol}_metrics.json"
            return httpx.Response(
                200,
                content=(FIXTURES_DIR / fixture_name).read_bytes(),
                headers={"content-type": "application/json"},
            )
        if len(parts) == 1:
            return httpx.Response(
                200,
                content=(FIXTURES_DIR / f"{symbol}_profile.json").read_bytes(),
                headers={"content-type": "application/json"},
            )
        if len(parts) == 2 and parts[1] == "financial-statement":
            section = request.url.params.get("section", "")
            return httpx.Response(
                200,
                content=(FIXTURES_DIR / f"{symbol}_{section}.json").read_bytes(),
                headers={"content-type": "application/json"},
            )
        return httpx.Response(404, text="not found")

    return VietcapFinancials(
        httpx.Client(transport=httpx.MockTransport(handle)),
        min_interval_s=0.0,
        clock=lambda: 0.0,
        sleep=lambda _s: None,
    )


def _load_statements(symbol: str, section: Section) -> RawStatements:
    return _fixture_adapter().statements(symbol, section)


def _load_profile(symbol: str) -> RawProfile:
    return _fixture_adapter().profile(symbol)


def test_classify_company_from_real_vietcap_fixtures() -> None:
    assert classify_company(_load_statements("VCB", "BALANCE_SHEET")) == "bank"
    assert classify_company(_load_statements("BVH", "BALANCE_SHEET")) == "insurance"
    assert classify_company(_load_statements("SSI", "BALANCE_SHEET")) == "securities"
    # FPT has 1 non-zero bsb field and 1 non-zero bss field, below threshold 10 -> normal.
    assert classify_company(_load_statements("FPT", "BALANCE_SHEET")) == "normal"


def test_classify_company_edge_cases() -> None:
    # No quarters -> normal even if years have many bsb fields (Ruling 6: latest quarter only).
    year_only = RawStatements(
        symbol="TEST",
        section="BALANCE_SHEET",
        statement="balance_sheet",
        years=[
            RawPeriod(
                period_type="year",
                fiscal_year=2025,
                fiscal_quarter=0,
                public_date=None,
                source_updated_at=None,
                values={f"bsb{idx}": Decimal(idx) for idx in range(1, 20)},
            )
        ],
        quarters=[],
    )
    assert classify_company(year_only) == "normal"

    # Below threshold (9 non-zero bsb fields) -> normal; zero values do not count.
    below_threshold = RawStatements(
        symbol="TEST",
        section="BALANCE_SHEET",
        statement="balance_sheet",
        years=[],
        quarters=[
            RawPeriod(
                period_type="quarter",
                fiscal_year=2026,
                fiscal_quarter=3,
                public_date=None,
                source_updated_at=None,
                values={
                    **{f"bsb{idx}": Decimal(idx) for idx in range(1, 10)},
                    "bsb10": Decimal("0"),
                    "bsb11": Decimal("0.0"),
                    "bsb12": Decimal("-0.0"),
                },
            )
        ],
    )
    assert classify_company(below_threshold) == "normal"

    # Exactly 10 non-zero fields in latest quarter (even if earlier quarter had a different type).
    at_threshold = RawStatements(
        symbol="TEST",
        section="BALANCE_SHEET",
        statement="balance_sheet",
        years=[],
        quarters=[
            RawPeriod(
                period_type="quarter",
                fiscal_year=2025,
                fiscal_quarter=4,
                public_date=None,
                source_updated_at=None,
                values={f"bsb{idx}": Decimal(idx) for idx in range(1, 25)},
            ),
            RawPeriod(
                period_type="quarter",
                fiscal_year=2026,
                fiscal_quarter=1,
                public_date=None,
                source_updated_at=None,
                values={f"bsi{idx}": Decimal(idx) for idx in range(1, 11)},
            ),
        ],
    )
    assert classify_company(at_threshold) == "insurance"


def test_statement_rows_maps_sections_notes_and_filters_keys() -> None:
    updated_at = datetime(2026, 10, 30, 12, 0, tzinfo=UTC)
    raw = RawStatements(
        symbol="FPT",
        section="BALANCE_SHEET",
        statement="balance_sheet",
        years=[
            RawPeriod(
                period_type="year",
                fiscal_year=2025,
                fiscal_quarter=0,
                public_date=date(2026, 3, 15),
                source_updated_at=updated_at,
                values={
                    "bsa1": Decimal("52625174861333.5"),
                    "nos1": Decimal("123456789"),
                    "organCode": Decimal("1"),
                    "ticker": Decimal("2"),
                    "createDate": Decimal("3"),
                    "BSA1": Decimal("4"),
                    "bsa_1": Decimal("5"),
                    "bsa": Decimal("6"),
                    "123": Decimal("7"),
                },
            )
        ],
        quarters=[
            RawPeriod(
                period_type="quarter",
                fiscal_year=2026,
                fiscal_quarter=3,
                public_date=date(2026, 10, 29),
                source_updated_at=updated_at,
                values={
                    "bsa2": Decimal("0"),
                    "nos9": Decimal("-500000"),
                },
            )
        ],
    )

    rows = statement_rows("FPT", "BALANCE_SHEET", raw)

    assert len(rows) == 3
    by_key = {
        (row.period_type, row.fiscal_year, row.fiscal_quarter, row.statement, row.item_code): row
        for row in rows
    }
    assert ("year", 2025, 0, "balance_sheet", "bsa1") in by_key
    assert ("year", 2025, 0, "note", "nos1") in by_key
    assert ("quarter", 2026, 3, "balance_sheet", "bsa2") not in by_key
    assert ("quarter", 2026, 3, "note", "nos9") in by_key

    bsa1_row = by_key[("year", 2025, 0, "balance_sheet", "bsa1")]
    assert bsa1_row.symbol == "FPT"
    assert bsa1_row.value == Decimal("52625174861333.5")
    assert bsa1_row.public_date == date(2026, 3, 15)
    assert bsa1_row.source_updated_at == updated_at

    # known_codes filters out unknown item codes.
    filtered = statement_rows("FPT", "BALANCE_SHEET", raw, known_codes={"bsa1", "nos9"})
    assert {(row.statement, row.item_code) for row in filtered} == {
        ("balance_sheet", "bsa1"),
        ("note", "nos9"),
    }


def test_statement_rows_section_mappings_on_real_fixtures() -> None:
    fpt_is = _load_statements("FPT", "INCOME_STATEMENT")
    is_rows = statement_rows("FPT", "INCOME_STATEMENT", fpt_is)
    assert is_rows
    assert {row.statement for row in is_rows} == {"income_statement"}

    fpt_cf = _load_statements("FPT", "CASH_FLOW")
    cf_rows = statement_rows("FPT", "CASH_FLOW", fpt_cf)
    assert cf_rows
    assert {row.statement for row in cf_rows} == {"cash_flow"}

    fpt_bs = _load_statements("FPT", "BALANCE_SHEET")
    fpt_bs_rows = statement_rows("FPT", "BALANCE_SHEET", fpt_bs)
    assert fpt_bs_rows
    assert {row.statement for row in fpt_bs_rows} == {"balance_sheet"}

    # SSI balance sheet contains non-null nos* fields which map to statement="note".
    ssi_bs = _load_statements("SSI", "BALANCE_SHEET")
    ssi_bs_rows = statement_rows("SSI", "BALANCE_SHEET", ssi_bs)
    assert {row.statement for row in ssi_bs_rows} == {"balance_sheet", "note"}
    assert all(row.item_code.startswith("nos") for row in ssi_bs_rows if row.statement == "note")

    # Known codes from merged metrics filter works on real statements across all 4 company types.
    known_codes = {item.item_code for item in _fixture_adapter().metrics()}
    filtered_is = statement_rows("FPT", "INCOME_STATEMENT", fpt_is, known_codes=known_codes)
    assert filtered_is
    assert all(row.item_code in known_codes for row in filtered_is)

    vcb_is = statement_rows(
        "VCB",
        "INCOME_STATEMENT",
        _load_statements("VCB", "INCOME_STATEMENT"),
        known_codes=known_codes,
    )
    vcb_bs = statement_rows(
        "VCB", "BALANCE_SHEET", _load_statements("VCB", "BALANCE_SHEET"), known_codes=known_codes
    )
    vcb_cf = statement_rows(
        "VCB", "CASH_FLOW", _load_statements("VCB", "CASH_FLOW"), known_codes=known_codes
    )
    assert any(row.item_code == "isb27" for row in vcb_is)
    assert any(row.item_code.startswith("bsb") for row in vcb_bs)
    assert any(row.item_code.startswith("cfb") for row in vcb_cf)

    bvh_is = statement_rows(
        "BVH",
        "INCOME_STATEMENT",
        _load_statements("BVH", "INCOME_STATEMENT"),
        known_codes=known_codes,
    )
    bvh_bs = statement_rows(
        "BVH", "BALANCE_SHEET", _load_statements("BVH", "BALANCE_SHEET"), known_codes=known_codes
    )
    bvh_cf = statement_rows(
        "BVH", "CASH_FLOW", _load_statements("BVH", "CASH_FLOW"), known_codes=known_codes
    )
    assert any(row.item_code.startswith("isi") for row in bvh_is)
    assert any(row.item_code.startswith("bsi") for row in bvh_bs)
    assert any(row.item_code.startswith("cfi") for row in bvh_cf)

    ssi_is = statement_rows(
        "SSI",
        "INCOME_STATEMENT",
        _load_statements("SSI", "INCOME_STATEMENT"),
        known_codes=known_codes,
    )
    ssi_bs = statement_rows(
        "SSI", "BALANCE_SHEET", _load_statements("SSI", "BALANCE_SHEET"), known_codes=known_codes
    )
    ssi_cf = statement_rows(
        "SSI", "CASH_FLOW", _load_statements("SSI", "CASH_FLOW"), known_codes=known_codes
    )
    assert any(row.item_code.startswith("iss") for row in ssi_is)
    assert any(row.item_code.startswith("bss") for row in ssi_bs)
    assert any(row.item_code.startswith("cfs") for row in ssi_cf)
    assert any(row.statement == "note" and row.item_code.startswith("nos") for row in ssi_bs)


def test_statement_rows_maps_all_note_prefixes() -> None:
    raw = RawStatements(
        symbol="MIX",
        section="BALANCE_SHEET",
        statement="balance_sheet",
        years=[
            RawPeriod(
                period_type="year",
                fiscal_year=2025,
                fiscal_quarter=0,
                public_date=None,
                source_updated_at=None,
                values={
                    "noc1": Decimal("1"),
                    "nob2": Decimal("2"),
                    "noi3": Decimal("3"),
                    "nos4": Decimal("4"),
                    "bsa1": Decimal("5"),
                },
            )
        ],
        quarters=[],
    )
    rows = statement_rows("MIX", "BALANCE_SHEET", raw)
    by_code = {row.item_code: row.statement for row in rows}
    assert by_code == {
        "noc1": "note",
        "nob2": "note",
        "noi3": "note",
        "nos4": "note",
        "bsa1": "balance_sheet",
    }


def test_statement_rows_warns_when_unknown_valid_pattern_codes_are_excluded(
    caplog: pytest.LogCaptureFixture,
) -> None:
    raw = RawStatements(
        symbol="FPT",
        section="BALANCE_SHEET",
        statement="balance_sheet",
        years=[
            RawPeriod(
                period_type="year",
                fiscal_year=2025,
                fiscal_quarter=0,
                public_date=None,
                source_updated_at=None,
                values={
                    "bsa1": Decimal("100"),
                    "bsx999": Decimal("42"),
                },
            )
        ],
        quarters=[],
    )
    with caplog.at_level(logging.WARNING):
        rows = statement_rows("FPT", "BALANCE_SHEET", raw, known_codes={"bsa1"})

    assert [row.item_code for row in rows] == ["bsa1"]
    warning_messages = [
        record.message for record in caplog.records if record.levelno == logging.WARNING
    ]
    assert any("FPT" in msg and "bsx999" in msg and "1" in msg for msg in warning_messages)


def test_statement_rows_omits_zero_values() -> None:
    raw = RawStatements(
        symbol="VCB",
        section="BALANCE_SHEET",
        statement="balance_sheet",
        years=[
            RawPeriod(
                period_type="year",
                fiscal_year=2025,
                fiscal_quarter=0,
                public_date=None,
                source_updated_at=None,
                values={
                    "bsb1": Decimal("500000"),
                    "bsb2": Decimal("-12500"),
                    "bsa1": Decimal("0"),
                    "bss1": Decimal("0.0"),
                },
            )
        ],
        quarters=[],
    )
    rows = statement_rows("VCB", "BALANCE_SHEET", raw)
    assert [(row.item_code, row.value) for row in rows] == [
        ("bsb1", Decimal("500000")),
        ("bsb2", Decimal("-12500")),
    ]


def test_statement_rows_preserves_revision_metadata_for_upsert() -> None:
    first_update = datetime(2026, 10, 29, 9, 0, tzinfo=UTC)
    second_update = datetime(2026, 11, 5, 16, 30, tzinfo=UTC)
    v1 = RawStatements(
        symbol="FPT",
        section="INCOME_STATEMENT",
        statement="income_statement",
        years=[],
        quarters=[
            RawPeriod(
                period_type="quarter",
                fiscal_year=2026,
                fiscal_quarter=3,
                public_date=date(2026, 10, 29),
                source_updated_at=first_update,
                values={"isa1": Decimal("1000000")},
            )
        ],
    )
    v2 = RawStatements(
        symbol="FPT",
        section="INCOME_STATEMENT",
        statement="income_statement",
        years=[],
        quarters=[
            RawPeriod(
                period_type="quarter",
                fiscal_year=2026,
                fiscal_quarter=3,
                public_date=date(2026, 10, 29),
                source_updated_at=second_update,
                values={"isa1": Decimal("1050000")},
            )
        ],
    )

    row_v1 = statement_rows("FPT", "INCOME_STATEMENT", v1)[0]
    row_v2 = statement_rows("FPT", "INCOME_STATEMENT", v2)[0]

    key_v1 = (
        row_v1.symbol,
        row_v1.period_type,
        row_v1.fiscal_year,
        row_v1.fiscal_quarter,
        row_v1.statement,
        row_v1.item_code,
    )
    key_v2 = (
        row_v2.symbol,
        row_v2.period_type,
        row_v2.fiscal_year,
        row_v2.fiscal_quarter,
        row_v2.statement,
        row_v2.item_code,
    )
    assert key_v1 == key_v2
    assert row_v1.source_updated_at == first_update
    assert row_v2.source_updated_at == second_update
    assert row_v2.value == Decimal("1050000")


def test_latest_period_ordering_and_formatting() -> None:
    assert latest_period([]) is None

    fpt_rows = statement_rows(
        "FPT", "INCOME_STATEMENT", _load_statements("FPT", "INCOME_STATEMENT")
    )
    assert latest_period(fpt_rows) == "2026Q3"

    year_only = [
        StatementRow(
            symbol="FPT",
            period_type="year",
            fiscal_year=2024,
            fiscal_quarter=0,
            statement="income_statement",
            item_code="isa1",
            value=Decimal("100"),
            public_date=None,
            source_updated_at=None,
        ),
        StatementRow(
            symbol="FPT",
            period_type="year",
            fiscal_year=2025,
            fiscal_quarter=0,
            statement="income_statement",
            item_code="isa1",
            value=Decimal("200"),
            public_date=None,
            source_updated_at=None,
        ),
    ]
    assert latest_period(year_only) == "2025Y"

    # Same year: Q4 (quarter=4) > Y (quarter=0).
    same_year = [
        year_only[1],
        StatementRow(
            symbol="FPT",
            period_type="quarter",
            fiscal_year=2025,
            fiscal_quarter=4,
            statement="income_statement",
            item_code="isa1",
            value=Decimal("50"),
            public_date=None,
            source_updated_at=None,
        ),
    ]
    assert latest_period(same_year) == "2025Q4"


def test_profile_row_maps_fields_and_fallbacks() -> None:
    fpt_raw = _load_profile("FPT")
    fpt_profile = profile_row("FPT", fpt_raw, "normal")
    assert fpt_profile == ProfileRow(
        symbol="FPT",
        company_type="normal",
        issue_shares=fpt_raw.issue_shares,
        name_vi=fpt_raw.name_vi,
        industry="Công nghệ Thông tin",
        source="vietcap",
    )

    fallback_raw = RawProfile(
        symbol="ABC",
        issue_shares=100_000,
        shares_mkt_cap=100_000,
        name_vi="   ",
        name_en="ABC Corp",
        com_type_code="CT",
        sector="  Technology  ",
        sector_vn="   ",
        icb_code_lv2=None,
        icb_code_lv4=None,
    )
    fallback_profile = profile_row("ABC", fallback_raw, "normal")
    assert fallback_profile == ProfileRow(
        symbol="ABC",
        company_type="normal",
        issue_shares=100_000,
        name_vi=None,
        industry="Technology",
        source="vietcap",
    )

    blank_industry_raw = RawProfile(
        symbol="XYZ",
        issue_shares=None,
        shares_mkt_cap=None,
        name_vi="XYZ JSC",
        name_en=None,
        com_type_code=None,
        sector="  ",
        sector_vn=None,
        icb_code_lv2=None,
        icb_code_lv4=None,
    )
    assert profile_row("XYZ", blank_industry_raw, "bank").industry is None


def test_normalize_functions_do_not_mutate_inputs() -> None:
    raw_bs = _load_statements("FPT", "BALANCE_SHEET")
    raw_bs_before = copy.deepcopy(raw_bs)
    known_codes = ["bsa1", "nos1"]
    known_codes_before = copy.deepcopy(known_codes)

    rows = statement_rows("FPT", "BALANCE_SHEET", raw_bs, known_codes=known_codes)
    company_type = classify_company(raw_bs)
    assert raw_bs == raw_bs_before
    assert known_codes == known_codes_before
    assert company_type == "normal"

    rows_before = copy.deepcopy(rows)
    _ = latest_period(rows)
    assert rows == rows_before

    raw_profile = _load_profile("VCB")
    raw_profile_before = copy.deepcopy(raw_profile)
    _ = profile_row("VCB", raw_profile, "bank")
    assert raw_profile == raw_profile_before

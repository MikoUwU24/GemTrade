from __future__ import annotations

import json
from datetime import date
from decimal import Decimal
from pathlib import Path

import httpx
import pytest

from gemtrade_data.adapters.base import SourceSymbolError, SourceUnavailable
from gemtrade_data.adapters.vietcap_financials import (
    DEFAULT_BASE_URL,
    FinancialsSource,
    RawShareholder,
    VietcapFinancials,
)

FIXTURES_DIR = Path(__file__).parent / "fixtures" / "vietcap"


def _load_fixture_bytes(name: str) -> bytes:
    return (FIXTURES_DIR / name).read_bytes()


def _mock_client(handler: httpx.MockTransport) -> httpx.Client:
    return httpx.Client(transport=handler)


def _fixture_transport() -> httpx.MockTransport:
    def handle(request: httpx.Request) -> httpx.Response:
        assert request.headers.get("accept") == "application/json"
        assert "gzip" in (request.headers.get("accept-encoding") or "")
        path = request.url.path
        parts = path.removeprefix("/api/iq-insight-service/v1/company/").split("/")
        symbol = parts[0]
        if parts == ["FPT", "shareholder"]:
            return httpx.Response(200, content=_load_fixture_bytes("shareholder_fpt.json"))
        if path.endswith("/financial-statement/metrics"):
            fixture_name = "metrics.json" if symbol == "FPT" else f"{symbol}_metrics.json"
            return httpx.Response(
                200,
                content=_load_fixture_bytes(fixture_name),
                headers={"content-type": "application/json"},
            )
        if len(parts) == 1:
            return httpx.Response(
                200,
                content=_load_fixture_bytes(f"{symbol}_profile.json"),
                headers={"content-type": "application/json"},
            )
        if len(parts) == 2 and parts[1] == "financial-statement":
            section = request.url.params.get("section", "")
            return httpx.Response(
                200,
                content=_load_fixture_bytes(f"{symbol}_{section}.json"),
                headers={"content-type": "application/json"},
            )
        return httpx.Response(404, text="not found")

    return httpx.MockTransport(handle)


def test_shareholders_parse_fraction_public_date_and_respect_global_interval() -> None:
    delays = []
    source = VietcapFinancials(
        _mock_client(_fixture_transport()), clock=lambda: 0.0, sleep=delays.append
    )
    source.profile("FPT")
    assert source.shareholders("FPT") == [
        RawShareholder(
            owner_name="Quỹ Đầu tư Mẫu",
            owner_code="QMAU",
            position="Cổ đông lớn",
            quantity=123_456_789,
            percentage=Decimal("0.081234"),
            owner_type="ORGANIZATION",
            public_date=date(2026, 11, 20),
        ),
        RawShareholder(
            owner_name="Nguyễn Văn Mẫu",
            owner_code=None,
            position=None,
            quantity=85_000_000,
            percentage=Decimal("0.055"),
            owner_type="INDIVIDUAL",
            public_date=date(2026, 11, 19),
        ),
    ]
    source.statements("FPT", "INCOME_STATEMENT")
    assert delays == [10.0, 10.0]
    assert source.shareholders_skipped == 0


def test_shareholders_count_and_skip_rows_with_missing_identity_or_invalid_amounts() -> None:
    first = json.loads(_load_fixture_bytes("shareholder_fpt.json"))["data"][0]
    bad = [
        {"ownerName": " "},
        {"publicDate": None},
        {"quantity": -1},
        {"percentage": "NaN"},
        {"percentage": 1.01},
        {"quantity": 3.5},
    ]
    payload = {"successful": True, "data": [first, *[{**first, **patch} for patch in bad]]}
    handler = httpx.MockTransport(lambda request: httpx.Response(200, json=payload))
    source = VietcapFinancials(_mock_client(handler))
    assert [row.owner_code for row in source.shareholders("FPT")] == ["QMAU"]
    assert source.shareholders_skipped == 6


@pytest.mark.parametrize("invalid", [[{"ownerName": "Missing date"}], {"rows": []}])
def test_invalid_shareholders_snapshot_is_not_treated_as_empty(invalid: object) -> None:
    handler = httpx.MockTransport(
        lambda request: httpx.Response(200, json={"successful": True, "data": invalid})
    )
    with pytest.raises(SourceUnavailable):
        VietcapFinancials(_mock_client(handler)).shareholders("FPT")


def test_parses_years_and_quarters() -> None:
    client = _mock_client(_fixture_transport())
    adapter: FinancialsSource = VietcapFinancials(
        client,
        min_interval_s=10.0,
        clock=lambda: 100.0,
        sleep=lambda _s: None,
    )

    result = adapter.statements("FPT", "INCOME_STATEMENT")

    assert result.symbol == "FPT"
    assert result.section == "INCOME_STATEMENT"
    assert result.statement == "income_statement"
    assert len(result.years) == 3
    assert len(result.quarters) == 8

    # lengthReport == 5 -> period_type="year", fiscal_quarter=0
    year_2023 = next(p for p in result.years if p.fiscal_year == 2023)
    assert year_2023.period_type == "year"
    assert year_2023.fiscal_quarter == 0
    assert year_2023.public_date == date(2024, 3, 9)
    assert year_2023.source_updated_at is not None
    assert year_2023.values["isa1"] == Decimal("52625174861333.0")

    # lengthReport == 3 -> period_type="quarter", fiscal_quarter=3
    q3_2026 = next(p for p in result.quarters if p.fiscal_year == 2026 and p.fiscal_quarter == 3)
    assert q3_2026.period_type == "quarter"
    assert q3_2026.fiscal_quarter == 3
    assert q3_2026.public_date == date(2026, 10, 29)
    assert "isa1" in q3_2026.values


def test_waits_min_interval_between_calls() -> None:
    now = [100.0]
    sleeps: list[float] = []

    def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        now[0] += seconds

    client = _mock_client(_fixture_transport())
    adapter = VietcapFinancials(
        client,
        min_interval_s=10.0,
        clock=lambda: now[0],
        sleep=fake_sleep,
    )

    adapter.profile("FPT")
    assert sleeps == []

    adapter.statements("FPT", "INCOME_STATEMENT")
    adapter.statements("FPT", "BALANCE_SHEET")

    assert sleeps == [10.0, 10.0]


def test_waits_after_failed_call_too() -> None:
    now = [50.0]
    sleeps: list[float] = []
    calls = [0]

    def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        now[0] += seconds

    def handle(_request: httpx.Request) -> httpx.Response:
        calls[0] += 1
        if calls[0] == 1:
            return httpx.Response(503, text="service unavailable")
        if calls[0] == 2:
            raise httpx.ConnectError("connection reset")
        return httpx.Response(
            200,
            content=_load_fixture_bytes("FPT_profile.json"),
            headers={"content-type": "application/json"},
        )

    adapter = VietcapFinancials(
        _mock_client(httpx.MockTransport(handle)),
        min_interval_s=10.0,
        clock=lambda: now[0],
        sleep=fake_sleep,
    )

    with pytest.raises(SourceUnavailable):
        adapter.profile("FPT")
    assert sleeps == []

    with pytest.raises(SourceUnavailable):
        adapter.profile("FPT")
    assert sleeps == [10.0]

    profile = adapter.profile("FPT")
    assert profile.symbol == "FPT"
    assert sleeps == [10.0, 10.0]


def test_cloudflare_html_raises_source_unavailable() -> None:
    cloudflare_html = (
        "<!DOCTYPE html><html><head><title>Just a moment...</title></head>"
        "<body>Checking your browser before accessing trading.vietcap.com.vn</body></html>"
    )

    def handle(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            text=cloudflare_html,
            headers={"content-type": "text/html; charset=UTF-8"},
        )

    adapter = VietcapFinancials(
        _mock_client(httpx.MockTransport(handle)),
        min_interval_s=10.0,
        clock=lambda: 0.0,
        sleep=lambda _s: None,
    )

    with pytest.raises(SourceUnavailable, match="403"):
        adapter.statements("FPT", "BALANCE_SHEET")


def test_unsuccessful_payload_raises() -> None:
    payload = {
        "status": 200,
        "code": 1,
        "msg": "Symbol not found",
        "successful": False,
        "data": None,
    }

    def handle(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=json.dumps(payload).encode("utf-8"),
            headers={"content-type": "application/json"},
        )

    adapter = VietcapFinancials(
        _mock_client(httpx.MockTransport(handle)),
        min_interval_s=10.0,
        clock=lambda: 0.0,
        sleep=lambda _s: None,
    )

    with pytest.raises(SourceUnavailable, match="unsuccessful"):
        adapter.profile("UNKNOWN")


def test_metrics_maps_titles_across_all_company_types_and_paces() -> None:
    now = [100.0]
    sleeps: list[float] = []
    requested_paths: list[str] = []

    def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        now[0] += seconds

    base_transport = _fixture_transport()

    def tracking_handle(request: httpx.Request) -> httpx.Response:
        requested_paths.append(request.url.path)
        return base_transport.handle_request(request)

    adapter = VietcapFinancials(
        _mock_client(httpx.MockTransport(tracking_handle)),
        min_interval_s=10.0,
        clock=lambda: now[0],
        sleep=fake_sleep,
    )

    items = adapter.metrics()

    assert requested_paths == [
        "/api/iq-insight-service/v1/company/FPT/financial-statement/metrics",
        "/api/iq-insight-service/v1/company/VCB/financial-statement/metrics",
        "/api/iq-insight-service/v1/company/BVH/financial-statement/metrics",
        "/api/iq-insight-service/v1/company/SSI/financial-statement/metrics",
    ]
    assert sleeps == [10.0, 10.0, 10.0]

    # Deduplicated by (statement, item_code) with null-field section headers skipped.
    keys = [(item.statement, item.item_code) for item in items]
    assert len(keys) == len(set(keys))
    assert len(items) == 1964

    by_key = {(item.statement, item.item_code): item for item in items}
    bsa1 = by_key[("balance_sheet", "bsa1")]
    assert bsa1.title_vi == "TÀI SẢN NGẮN HẠN"
    assert bsa1.title_en == "CURRENT ASSETS"
    assert bsa1.level == 1
    assert bsa1.parent is None
    assert bsa1.name == "BSA1"

    # Sector-specific codes from bank (VCB), insurance (BVH), securities (SSI) are present.
    assert ("income_statement", "isb27") in by_key
    assert ("balance_sheet", "bsb97") in by_key
    assert ("cash_flow", "cfb75") in by_key
    assert ("note", "nob152") in by_key
    assert ("income_statement", "isi103") in by_key
    assert any(stmt == "balance_sheet" and code.startswith("bsi") for stmt, code in by_key)
    assert any(stmt == "cash_flow" and code.startswith("cfi") for stmt, code in by_key)
    assert ("note", "noi1") in by_key
    assert ("income_statement", "iss115") in by_key
    assert ("balance_sheet", "bss214") in by_key
    assert ("cash_flow", "cfs165") in by_key
    assert ("note", "nos1") in by_key


def test_parses_profile_fields_across_company_types() -> None:
    adapter = VietcapFinancials(
        _mock_client(_fixture_transport()),
        min_interval_s=0.0,
        clock=lambda: 0.0,
        sleep=lambda _s: None,
    )

    expected = {
        "FPT": ("CT", "Technology", "Công nghệ Thông tin", "9500"),
        "VCB": ("NH", "Banks", "Ngân hàng", "8300"),
        "BVH": ("BH", "Insurance", "Bảo hiểm", "8500"),
        "SSI": ("CK", "Financial Services", "Dịch vụ tài chính", "8700"),
    }
    for symbol, (com_type, sector, sector_vn, icb2) in expected.items():
        profile = adapter.profile(symbol)
        assert profile.symbol == symbol
        assert profile.com_type_code == com_type
        assert profile.sector == sector
        assert profile.sector_vn == sector_vn
        assert profile.icb_code_lv2 == icb2
        assert profile.issue_shares is not None and profile.issue_shares > 0
        assert profile.name_vi is not None and len(profile.name_vi) > 0


def test_omits_null_values_and_preserves_exact_vnd_decimal() -> None:
    payload = {
        "successful": True,
        "data": {
            "years": [
                {
                    "organCode": "FPT",
                    "ticker": "FPT",
                    "yearReport": 2025,
                    "lengthReport": 5,
                    "publicDate": None,
                    "updateDate": None,
                    "isa1": 52625174861333.0,
                    "isa2": None,
                    "isa3": 0.0,
                }
            ],
            "quarters": [],
        },
    }

    def handle(request: httpx.Request) -> httpx.Response:
        assert str(request.url).startswith(DEFAULT_BASE_URL)
        return httpx.Response(200, json=payload)

    adapter = VietcapFinancials(
        _mock_client(httpx.MockTransport(handle)),
        min_interval_s=0.0,
        clock=lambda: 0.0,
        sleep=lambda _s: None,
    )

    result = adapter.statements("FPT", "INCOME_STATEMENT")
    period = result.years[0]
    assert period.values == {
        "isa1": Decimal("52625174861333.0"),
        "isa3": Decimal("0.0"),
    }
    assert "isa2" not in period.values
    assert "yearReport" not in period.values


def test_non_numeric_int_fields_return_none() -> None:
    payload = {
        "successful": True,
        "data": {
            "issueShare": "N/A",
            "numberOfSharesMktCap": "Infinity",
            "viOrganName": "Test Corp",
        },
    }

    adapter = VietcapFinancials(
        _mock_client(httpx.MockTransport(lambda _req: httpx.Response(200, json=payload))),
        min_interval_s=0.0,
        clock=lambda: 0.0,
        sleep=lambda _s: None,
    )

    profile = adapter.profile("TEST")
    assert profile.issue_shares is None
    assert profile.shares_mkt_cap is None
    assert profile.name_vi == "Test Corp"


def test_http_404_and_empty_data_raise_source_symbol_error() -> None:
    def handle_404(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"successful": False, "msg": "Not Found"})

    adapter_404 = VietcapFinancials(
        _mock_client(httpx.MockTransport(handle_404)),
        min_interval_s=0.0,
        clock=lambda: 0.0,
        sleep=lambda _s: None,
    )
    with pytest.raises(SourceSymbolError, match="404"):
        adapter_404.statements("UNKNOWN", "INCOME_STATEMENT")

    for empty_data in (None, {}):
        adapter_empty = VietcapFinancials(
            _mock_client(
                httpx.MockTransport(
                    lambda _req, d=empty_data: httpx.Response(
                        200, json={"successful": True, "data": d}
                    )
                )
            ),
            min_interval_s=0.0,
            clock=lambda: 0.0,
            sleep=lambda _s: None,
        )
        with pytest.raises(SourceSymbolError):
            adapter_empty.profile("UNKNOWN")

from __future__ import annotations

import logging
import os
from collections.abc import Iterator, Mapping
from dataclasses import replace
from datetime import datetime, timedelta
from decimal import Decimal
from pathlib import Path

import httpx
import psycopg
import pyarrow.parquet as pq
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, SAFE_DATABASE_NAME

from gemtrade_data.adapters.base import SourceAuthError, SourceSymbolError, SourceUnavailable
from gemtrade_data.adapters.vietcap_financials import (
    VN_TZ,
    FinancialItem,
    RawProfile,
    RawShareholder,
    RawStatements,
    Section,
    VietcapFinancials,
)
from gemtrade_data.bronze import BronzeWriter
from gemtrade_data.config import Settings
from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.jobs import financials_sync as financials_sync_module
from gemtrade_data.jobs.financials_sync import (
    SyncOptions,
    open_ssi_shares_lookup,
    pick_symbols,
    sync_financials,
)

FIXTURES_DIR = Path(__file__).parent / "fixtures" / "vietcap"
BASE_NOW = datetime(2030, 6, 15, 10, 0, 0, tzinfo=VN_TZ)
SECTIONS: tuple[Section, ...] = ("INCOME_STATEMENT", "BALANCE_SHEET", "CASH_FLOW")


def _load_fixture_bytes(name: str) -> bytes:
    return (FIXTURES_DIR / name).read_bytes()


def _fixture_adapter() -> VietcapFinancials:
    def handle(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        parts = path.removeprefix("/api/iq-insight-service/v1/company/").split("/")
        symbol = parts[0]
        if parts == ["FPT", "shareholder"]:
            return httpx.Response(200, content=_load_fixture_bytes("shareholder_fpt.json"))
        if path.endswith("/financial-statement/metrics"):
            fixture_name = "metrics.json" if symbol == "FPT" else f"{symbol}_metrics.json"
            return httpx.Response(200, content=_load_fixture_bytes(fixture_name))
        if len(parts) == 1:
            return httpx.Response(200, content=_load_fixture_bytes(f"{symbol}_profile.json"))
        section = request.url.params.get("section", "")
        return httpx.Response(200, content=_load_fixture_bytes(f"{symbol}_{section}.json"))

    client = httpx.Client(transport=httpx.MockTransport(handle))
    return VietcapFinancials(client, min_interval_s=0.0, clock=lambda: 0.0, sleep=lambda _s: None)


def _load_fixture_symbol(
    fixture_symbol: str,
    target_symbol: str | None = None,
) -> tuple[dict[Section, RawStatements], RawProfile]:
    adapter = _fixture_adapter()
    symbol = target_symbol or fixture_symbol
    stmts: dict[Section, RawStatements] = {}
    for section in SECTIONS:
        raw = adapter.statements(fixture_symbol, section)
        stmts[section] = replace(raw, symbol=symbol)
    raw_profile = replace(adapter.profile(fixture_symbol), symbol=symbol)
    return stmts, raw_profile


def _empty_symbol_bundle(symbol: str) -> tuple[dict[Section, RawStatements], RawProfile]:
    stmts: dict[Section, RawStatements] = {
        "INCOME_STATEMENT": RawStatements(
            symbol=symbol,
            section="INCOME_STATEMENT",
            statement="income_statement",
            years=[],
            quarters=[],
            raw_body='{"successful":true,"data":{"years":[],"quarters":[]}}',
        ),
        "BALANCE_SHEET": RawStatements(
            symbol=symbol,
            section="BALANCE_SHEET",
            statement="balance_sheet",
            years=[],
            quarters=[],
            raw_body='{"successful":true,"data":{"years":[],"quarters":[]}}',
        ),
        "CASH_FLOW": RawStatements(
            symbol=symbol,
            section="CASH_FLOW",
            statement="cash_flow",
            years=[],
            quarters=[],
            raw_body='{"successful":true,"data":{"years":[],"quarters":[]}}',
        ),
    }
    profile = RawProfile(
        symbol=symbol,
        issue_shares=10_000_000,
        shares_mkt_cap=10_000_000,
        name_vi=f"Company {symbol}",
        name_en=f"Company {symbol}",
        com_type_code="CT",
        sector="Technology",
        sector_vn="Công nghệ",
        icb_code_lv2="9500",
        icb_code_lv4="9537",
        raw_body='{"successful":true,"data":{"issueShare":10000000}}',
    )
    return stmts, profile


class FakeFinancialsSource:
    """Fixture-backed FinancialsSource with per-symbol fault injection."""

    def __init__(
        self,
        bundles: Mapping[str, tuple[dict[Section, RawStatements], RawProfile]],
        *,
        items: list[FinancialItem] | None = None,
        fail_symbols: Mapping[str, Exception] | None = None,
    ) -> None:
        self._bundles = dict(bundles)
        self._items = items if items is not None else _fixture_adapter().metrics()
        self._fail_symbols = dict(fail_symbols or {})
        self.holders: list[RawShareholder] = []
        self.shareholders_skipped = 0
        self.metrics_calls = 0
        self.statement_calls: list[tuple[str, Section]] = []
        self.profile_calls: list[str] = []

    def shareholders(self, symbol: str) -> list[RawShareholder]:
        return self.holders

    def metrics(self) -> list[FinancialItem]:
        self.metrics_calls += 1
        return list(self._items)

    def statements(self, symbol: str, section: Section) -> RawStatements:
        self.statement_calls.append((symbol, section))
        if symbol in self._fail_symbols:
            raise self._fail_symbols[symbol]
        return self._bundles[symbol][0][section]

    def profile(self, symbol: str) -> RawProfile:
        self.profile_calls.append(symbol)
        if symbol in self._fail_symbols:
            raise self._fail_symbols[symbol]
        return self._bundles[symbol][1]


def _seed_stocks(conn: psycopg.Connection, symbols: list[str]) -> None:
    upsert_instruments(
        conn,
        [InstrumentInfo(sym, "HOSE", f"Stock {sym}", "stock", 0) for sym in symbols],
    )
    conn.commit()


def _cleanup_financials(conn: psycopg.Connection) -> None:
    conn.rollback()
    conn.execute(
        "TRUNCATE financial_statements, company_profiles, financial_fetch_state,"
        " financial_items, instruments, job_runs CASCADE"
    )
    conn.commit()


@pytest.fixture
def fin_db(db_conn: psycopg.Connection) -> Iterator[psycopg.Connection]:
    _cleanup_financials(db_conn)
    try:
        yield db_conn
    finally:
        _cleanup_financials(db_conn)


def _make_bronze(tmp_path: Path) -> BronzeWriter:
    return BronzeWriter(f"file://{tmp_path}", now=lambda: BASE_NOW)


@pytest.mark.db
def test_shareholders_replace_the_previous_snapshot(
    fin_db: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_stocks(fin_db, ["FPT"])
    source = FakeFinancialsSource({"FPT": _load_fixture_symbol("FPT")})
    source.holders = _fixture_adapter().shareholders("FPT")
    options = SyncOptions(symbols=["FPT"], now=lambda: BASE_NOW)
    result = sync_financials(fin_db, source, _make_bronze(tmp_path), options)
    assert result.detail["shareholders_failed"] == []
    assert fin_db.execute("SELECT count(*) FROM company_shareholders").fetchone() == (2,)
    source.holders = [replace(source.holders[0], quantity=123)]
    source.shareholders_skipped = 2
    again = sync_financials(fin_db, source, _make_bronze(tmp_path), options)
    assert again.detail["shareholders_skipped"] == 2
    rows = fin_db.execute(
        "SELECT symbol,owner_name,owner_code,position,quantity,percentage,owner_type,public_date"
        " FROM company_shareholders"
    ).fetchall()
    assert rows == [
        (
            "FPT",
            "Quỹ Đầu tư Mẫu",
            "QMAU",
            "Cổ đông lớn",
            123,
            Decimal("0.081234"),
            "ORGANIZATION",
            datetime(2026, 11, 20).date(),
        )
    ]


@pytest.mark.db
def test_valid_empty_shareholders_clears_only_the_target_stock(
    fin_db: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_stocks(fin_db, ["FPT", "VCB"])
    fin_db.execute(
        "INSERT INTO company_shareholders(symbol,owner_name,quantity,percentage,public_date)"
        " SELECT symbol,'Previous',1,0.01,'2025-12-31' FROM instruments"
    )
    source = FakeFinancialsSource({"FPT": _load_fixture_symbol("FPT")})
    result = sync_financials(
        fin_db, source, _make_bronze(tmp_path), SyncOptions(symbols=["FPT"], now=lambda: BASE_NOW)
    )
    assert result.status == "success"
    assert fin_db.execute("SELECT symbol FROM company_shareholders").fetchall() == [("VCB",)]


@pytest.mark.db
@pytest.mark.parametrize("failure", ["offline", "duplicate"])
def test_shareholders_failure_keeps_old_snapshot_and_committed_statements(
    fin_db: psycopg.Connection, tmp_path: Path, failure: str
) -> None:
    _seed_stocks(fin_db, ["FPT"])
    fin_db.execute(
        "INSERT INTO company_shareholders(symbol,owner_name,quantity,percentage,public_date)"
        " VALUES ('FPT','Previous',1,0.01,'2025-12-31')"
    )
    fin_db.commit()

    class UnavailableHolders(FakeFinancialsSource):
        def shareholders(self, symbol: str) -> list[RawShareholder]:
            with psycopg.connect(
                os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
            ) as other:
                assert other.execute(
                    "SELECT 1 FROM financial_statements WHERE symbol='FPT' LIMIT 1"
                ).fetchone() == (1,)
            if failure == "offline":
                raise SourceUnavailable("no shareholder snapshot")
            holder = _fixture_adapter().shareholders("FPT")[0]
            return [holder, holder]

    source = UnavailableHolders({"FPT": _load_fixture_symbol("FPT")})
    outcome = sync_financials(
        fin_db, source, _make_bronze(tmp_path), SyncOptions(symbols=["FPT"], now=lambda: BASE_NOW)
    )
    assert outcome.status == "partial"
    assert outcome.detail["shareholders_failed"] == ["FPT"]
    assert outcome.detail["symbols_failed"] == [] and outcome.detail["symbols_ok"] == 1
    assert outcome.rows > 0
    assert fin_db.execute("SELECT owner_name FROM company_shareholders").fetchall() == [
        ("Previous",)
    ]
    assert fin_db.execute("SELECT status FROM financial_fetch_state").fetchall() == [("ok",)]


@pytest.mark.db
def test_first_run_loads_statements_profile_and_state(
    fin_db: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_stocks(fin_db, ["FS_FPT", "FS_VCB"])
    source = FakeFinancialsSource(
        {
            "FS_FPT": _load_fixture_symbol("FPT", "FS_FPT"),
            "FS_VCB": _load_fixture_symbol("VCB", "FS_VCB"),
        }
    )

    outcome = sync_financials(
        fin_db,
        source,
        _make_bronze(tmp_path),
        SyncOptions(max_symbols=10, run_id="run-01", now=lambda: BASE_NOW),
    )

    assert outcome.status == "success"
    assert outcome.rows > 0
    assert source.metrics_calls == 1

    item_count = fin_db.execute("SELECT count(*) FROM financial_items").fetchone()
    assert item_count is not None and item_count[0] > 0

    profiles = fin_db.execute(
        "SELECT symbol, company_type, issue_shares, source FROM company_profiles ORDER BY symbol"
    ).fetchall()
    assert [row[0] for row in profiles] == ["FS_FPT", "FS_VCB"]
    assert profiles[0][1] == "normal"
    assert profiles[1][1] == "bank"
    assert all(row[2] is not None and row[2] > 0 for row in profiles)
    assert all(row[3] == "vietcap" for row in profiles)

    states = fin_db.execute(
        "SELECT symbol, status, latest_period, attempts, error"
        " FROM financial_fetch_state ORDER BY symbol"
    ).fetchall()
    assert len(states) == 2
    for sym, status, latest, attempts, error in states:
        assert sym in {"FS_FPT", "FS_VCB"}
        assert status == "ok"
        assert latest is not None
        assert attempts == 1
        assert error is None

    stmt_count = fin_db.execute(
        "SELECT count(*) FROM financial_statements WHERE symbol = 'FS_FPT'"
    ).fetchone()
    assert stmt_count is not None and stmt_count[0] > 0

    bronze_file = (
        tmp_path / "bronze" / "vietcap" / "financials" / "dt=2030-06-15" / "run-01-FS_FPT.parquet"
    )
    assert bronze_file.exists()
    table = pq.read_table(bronze_file)
    assert table.num_rows == 4
    assert "endpoint" in table.column_names
    assert "body" in table.column_names


@pytest.mark.db
def test_rerun_upserts_without_duplicates(fin_db: psycopg.Connection, tmp_path: Path) -> None:
    _seed_stocks(fin_db, ["FS_FPT"])
    stmts, profile = _load_fixture_symbol("FPT", "FS_FPT")
    source = FakeFinancialsSource({"FS_FPT": (stmts, profile)})

    sync_financials(
        fin_db,
        source,
        _make_bronze(tmp_path),
        SyncOptions(max_symbols=10, run_id="run-01", now=lambda: BASE_NOW),
    )
    first_count_row = fin_db.execute(
        "SELECT count(*) FROM financial_statements WHERE symbol = 'FS_FPT'"
    ).fetchone()
    assert first_count_row is not None
    first_count = int(first_count_row[0])

    # Modify one value in the fake source (2023 annual isa1) and rerun
    income = stmts["INCOME_STATEMENT"]
    updated_years = []
    target_new_value = Decimal("99999999999999")
    for period in income.years:
        if period.fiscal_year == 2023 and "isa1" in period.values:
            new_values = dict(period.values)
            new_values["isa1"] = target_new_value
            updated_years.append(replace(period, values=new_values))
        else:
            updated_years.append(period)
    stmts_v2 = dict(stmts)
    stmts_v2["INCOME_STATEMENT"] = replace(income, years=updated_years)
    source_v2 = FakeFinancialsSource({"FS_FPT": (stmts_v2, profile)})

    outcome = sync_financials(
        fin_db,
        source_v2,
        _make_bronze(tmp_path),
        SyncOptions(
            max_symbols=10,
            run_id="run-02",
            now=lambda: BASE_NOW + timedelta(days=1),
        ),
    )
    assert outcome.status == "success"

    second_count_row = fin_db.execute(
        "SELECT count(*) FROM financial_statements WHERE symbol = 'FS_FPT'"
    ).fetchone()
    assert second_count_row is not None
    assert int(second_count_row[0]) == first_count

    val_row = fin_db.execute(
        "SELECT value FROM financial_statements"
        " WHERE symbol = 'FS_FPT' AND period_type = 'year'"
        "   AND fiscal_year = 2023 AND fiscal_quarter = 0"
        "   AND statement = 'income_statement' AND item_code = 'isa1'"
    ).fetchone()
    assert val_row is not None
    assert val_row[0] == target_new_value


@pytest.mark.db
def test_source_failure_keeps_old_rows_and_requeues(
    fin_db: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_stocks(fin_db, ["FS_AAA", "FS_BBB"])
    bundle_a = _load_fixture_symbol("FPT", "FS_AAA")
    bundle_b = _load_fixture_symbol("VCB", "FS_BBB")

    # Initial successful run for FS_BBB so it has existing rows in DB
    sync_financials(
        fin_db,
        FakeFinancialsSource({"FS_BBB": bundle_b}),
        _make_bronze(tmp_path),
        SyncOptions(symbols=["FS_BBB"], run_id="seed-b", now=lambda: BASE_NOW),
    )
    old_b_count_row = fin_db.execute(
        "SELECT count(*) FROM financial_statements WHERE symbol = 'FS_BBB'"
    ).fetchone()
    assert old_b_count_row is not None
    old_b_count = int(old_b_count_row[0])
    assert old_b_count > 0

    # Second run: FS_AAA succeeds (never fetched -> picked 1st), FS_BBB fails (Cloudflare 403)
    failing_source = FakeFinancialsSource(
        {"FS_AAA": bundle_a, "FS_BBB": bundle_b},
        fail_symbols={"FS_BBB": SourceUnavailable("Vietcap returned HTTP 403 Cloudflare")},
    )
    outcome = sync_financials(
        fin_db,
        failing_source,
        _make_bronze(tmp_path),
        SyncOptions(
            max_symbols=10,
            run_id="run-fail",
            now=lambda: BASE_NOW + timedelta(hours=1),
        ),
    )
    assert outcome.status == "partial"

    # FS_AAA committed cleanly
    state_a = fin_db.execute(
        "SELECT status, error FROM financial_fetch_state WHERE symbol = 'FS_AAA'"
    ).fetchone()
    assert state_a == ("ok", None)

    # FS_BBB marked failed, error recorded, old statements preserved
    state_b = fin_db.execute(
        "SELECT status, error FROM financial_fetch_state WHERE symbol = 'FS_BBB'"
    ).fetchone()
    assert state_b is not None
    assert state_b[0] == "failed"
    assert "403" in str(state_b[1])

    after_b_count_row = fin_db.execute(
        "SELECT count(*) FROM financial_statements WHERE symbol = 'FS_BBB'"
    ).fetchone()
    assert after_b_count_row is not None
    assert int(after_b_count_row[0]) == old_b_count

    # Within 24h cooldown failed FS_BBB is skipped; after 24h it is picked BEFORE ok FS_AAA
    during_cooldown = pick_symbols(fin_db, limit=2, now=BASE_NOW + timedelta(hours=2))
    fin_db.rollback()
    assert during_cooldown == ["FS_AAA"]

    after_cooldown = pick_symbols(fin_db, limit=2, now=BASE_NOW + timedelta(hours=26))
    fin_db.rollback()
    assert after_cooldown == ["FS_BBB", "FS_AAA"]


@pytest.mark.db
def test_permanent_symbol_errors_do_not_stall_nightly_sync(
    fin_db: psycopg.Connection, tmp_path: Path
) -> None:
    bad_symbols = [f"FS_BAD{i}" for i in range(1, 6)]
    good_symbols = [f"FS_GOOD{i}" for i in range(1, 4)]
    all_symbols = [*bad_symbols, *good_symbols]
    _seed_stocks(fin_db, all_symbols)

    bundles = {sym: _load_fixture_symbol("FPT", sym) for sym in all_symbols}
    fail_map: dict[str, Exception] = {
        sym: SourceSymbolError(f"Vietcap returned HTTP 404 for /{sym}") for sym in bad_symbols
    }
    source = FakeFinancialsSource(bundles, fail_symbols=fail_map)

    run1 = sync_financials(
        fin_db,
        source,
        _make_bronze(tmp_path),
        SyncOptions(max_symbols=20, run_id="r3-run1", now=lambda: BASE_NOW),
    )
    assert run1.status == "partial"
    assert run1.detail["stopped_early"] is False
    assert run1.detail["symbols_ok"] == len(good_symbols)
    assert sorted(str(s) for s in run1.detail["symbols_failed"]) == sorted(bad_symbols)

    # Second run 2 hours later (within 24h failed cooldown): still refreshes all 3 good symbols
    run2 = sync_financials(
        fin_db,
        source,
        _make_bronze(tmp_path),
        SyncOptions(
            max_symbols=20,
            run_id="r3-run2",
            now=lambda: BASE_NOW + timedelta(hours=2),
        ),
    )
    assert run2.status == "success"
    assert run2.detail["stopped_early"] is False
    assert run2.detail["symbols_ok"] == len(good_symbols)
    assert run2.detail["symbols_failed"] == []


@pytest.mark.db
def test_stops_after_five_consecutive_failures(fin_db: psycopg.Connection, tmp_path: Path) -> None:
    symbols = [f"FS_F{i:02d}" for i in range(1, 8)]
    _seed_stocks(fin_db, symbols)
    bundles = {sym: _load_fixture_symbol("FPT", sym) for sym in symbols}
    fail_all = {sym: SourceUnavailable(f"HTTP 403 for {sym}") for sym in symbols}
    source = FakeFinancialsSource(bundles, fail_symbols=fail_all)

    outcome = sync_financials(
        fin_db,
        source,
        _make_bronze(tmp_path),
        SyncOptions(max_symbols=10, run_id="run-5fail", now=lambda: BASE_NOW),
    )

    assert outcome.status == "partial"
    assert outcome.detail["stopped_early"] is True
    called_symbols = list(dict.fromkeys(sym for sym, _ in source.statement_calls))
    assert len(called_symbols) == 5
    assert called_symbols == symbols[:5]
    # Symbols 6 and 7 were never called and remain NULL (never fetched)
    untouched = fin_db.execute(
        "SELECT symbol, status FROM financial_fetch_state WHERE symbol = ANY(%s) ORDER BY symbol",
        (symbols[5:],),
    ).fetchall()
    assert untouched == [("FS_F06", None), ("FS_F07", None)]


@pytest.mark.db
def test_empty_symbol_is_skipped_for_seven_days(fin_db: psycopg.Connection, tmp_path: Path) -> None:
    _seed_stocks(fin_db, ["FS_NEW"])
    source = FakeFinancialsSource({"FS_NEW": _empty_symbol_bundle("FS_NEW")})

    outcome = sync_financials(
        fin_db,
        source,
        _make_bronze(tmp_path),
        SyncOptions(max_symbols=10, run_id="run-empty", now=lambda: BASE_NOW),
    )
    assert outcome.status == "success"

    state = fin_db.execute(
        "SELECT status, latest_period, error FROM financial_fetch_state WHERE symbol = 'FS_NEW'"
    ).fetchone()
    assert state == ("empty", None, None)

    # 6 days later: still within 7-day cooldown -> skipped
    picked_day6 = pick_symbols(fin_db, limit=10, now=BASE_NOW + timedelta(days=6))
    fin_db.rollback()
    assert picked_day6 == []

    # 7 days later: cooldown elapsed -> eligible again
    picked_day7 = pick_symbols(fin_db, limit=10, now=BASE_NOW + timedelta(days=7))
    fin_db.rollback()
    assert picked_day7 == ["FS_NEW"]


@pytest.mark.db
def test_concurrent_runs_never_pick_the_same_symbol(fin_db: psycopg.Connection) -> None:
    symbols = ["FS_C01", "FS_C02", "FS_C03", "FS_C04"]
    _seed_stocks(fin_db, symbols)

    url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    conn2 = psycopg.connect(url, autocommit=False, connect_timeout=3)
    try:
        db_row = conn2.execute("SELECT current_database()").fetchone()
        assert db_row is not None and db_row[0] == SAFE_DATABASE_NAME
        conn2.rollback()

        first_batch = pick_symbols(fin_db, limit=2, now=BASE_NOW)
        # While fin_db still holds FOR UPDATE SKIP LOCKED locks:
        second_batch = pick_symbols(conn2, limit=2, now=BASE_NOW)

        assert len(first_batch) == 2
        assert len(second_batch) == 2
        assert set(first_batch).isdisjoint(set(second_batch))
        assert set(first_batch) | set(second_batch) == set(symbols)
    finally:
        conn2.rollback()
        conn2.close()
        fin_db.rollback()


@pytest.mark.db
def test_budget_limits_symbols_per_run(fin_db: psycopg.Connection, tmp_path: Path) -> None:
    symbols = ["FS_B01", "FS_B02", "FS_B03", "FS_B04", "FS_B05"]
    _seed_stocks(fin_db, symbols)
    bundles = {sym: _load_fixture_symbol("FPT", sym) for sym in symbols}
    source = FakeFinancialsSource(bundles)

    outcome = sync_financials(
        fin_db,
        source,
        _make_bronze(tmp_path),
        SyncOptions(max_symbols=2, run_id="run-budget", now=lambda: BASE_NOW),
    )

    assert outcome.status == "success"
    called = list(dict.fromkeys(sym for sym, _ in source.statement_calls))
    assert len(called) == 2
    assert called == ["FS_B01", "FS_B02"]


@pytest.mark.db
def test_ssi_cross_check_warns_over_one_percent(
    fin_db: psycopg.Connection,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _seed_stocks(fin_db, ["FS_FPT"])
    stmts, profile = _load_fixture_symbol("FPT", "FS_FPT")
    assert profile.issue_shares is not None
    vietcap_shares = profile.issue_shares
    # 5% higher in SSI -> > 1% mismatch
    ssi_shares_value = int(vietcap_shares * 1.05)

    with caplog.at_level(logging.WARNING):
        outcome = sync_financials(
            fin_db,
            FakeFinancialsSource({"FS_FPT": (stmts, profile)}),
            _make_bronze(tmp_path),
            SyncOptions(
                max_symbols=10,
                run_id="run-ssi",
                now=lambda: BASE_NOW,
                ssi_shares=lambda _sym: ssi_shares_value,
            ),
        )

    assert outcome.status == "success"
    assert outcome.detail["ssi_cross_check"] == "enabled"
    mismatches = outcome.detail["share_mismatches"]
    assert isinstance(mismatches, list) and len(mismatches) == 1
    assert mismatches[0]["symbol"] == "FS_FPT"
    assert any("FS_FPT" in record.message for record in caplog.records)

    # Stored issue_shares must still be Vietcap's value (never auto-overwritten)
    stored = fin_db.execute(
        "SELECT issue_shares FROM company_profiles WHERE symbol = 'FS_FPT'"
    ).fetchone()
    assert stored == (vietcap_shares,)


@pytest.mark.db
def test_ssi_cross_check_skipped_without_credentials(
    fin_db: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_stocks(fin_db, ["FS_FPT"])
    source = FakeFinancialsSource({"FS_FPT": _load_fixture_symbol("FPT", "FS_FPT")})

    outcome = sync_financials(
        fin_db,
        source,
        _make_bronze(tmp_path),
        SyncOptions(max_symbols=10, run_id="run-no-ssi", now=lambda: BASE_NOW, ssi_shares=None),
    )

    assert outcome.status == "success"
    assert outcome.detail["ssi_cross_check"] == "skipped"
    assert outcome.detail["share_mismatches"] == []


@pytest.mark.db
def test_ssi_cross_check_auth_error_warns_and_does_not_fail_sync(
    fin_db: psycopg.Connection,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _seed_stocks(fin_db, ["FS_FPT"])
    source = FakeFinancialsSource({"FS_FPT": _load_fixture_symbol("FPT", "FS_FPT")})

    def failing_ssi(_symbol: str) -> int | None:
        raise SourceAuthError("SSI rejected HTTP 403 unregistered IP")

    with caplog.at_level(logging.WARNING):
        outcome = sync_financials(
            fin_db,
            source,
            _make_bronze(tmp_path),
            SyncOptions(
                max_symbols=10,
                run_id="run-ssi-auth-err",
                now=lambda: BASE_NOW,
                ssi_shares=failing_ssi,
            ),
        )

    assert outcome.status == "success"
    assert outcome.rows > 0
    assert outcome.detail["ssi_cross_check"] == "enabled"
    assert outcome.detail["share_mismatches"] == []
    assert any("FS_FPT" in record.message for record in caplog.records)


@pytest.mark.db
def test_sync_preserves_sector_specific_codes_across_company_types(
    fin_db: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_stocks(fin_db, ["FS_VCB", "FS_BVH", "FS_SSI"])
    source = FakeFinancialsSource(
        {
            "FS_VCB": _load_fixture_symbol("VCB", "FS_VCB"),
            "FS_BVH": _load_fixture_symbol("BVH", "FS_BVH"),
            "FS_SSI": _load_fixture_symbol("SSI", "FS_SSI"),
        }
    )

    outcome = sync_financials(
        fin_db,
        source,
        _make_bronze(tmp_path),
        SyncOptions(max_symbols=10, run_id="run-sectors", now=lambda: BASE_NOW),
    )

    assert outcome.status == "success"
    vcb_codes = {
        row[0]
        for row in fin_db.execute(
            "SELECT DISTINCT item_code FROM financial_statements WHERE symbol = 'FS_VCB'"
        ).fetchall()
    }
    bvh_codes = {
        row[0]
        for row in fin_db.execute(
            "SELECT DISTINCT item_code FROM financial_statements WHERE symbol = 'FS_BVH'"
        ).fetchall()
    }
    ssi_rows = fin_db.execute(
        "SELECT DISTINCT statement, item_code FROM financial_statements WHERE symbol = 'FS_SSI'"
    ).fetchall()
    ssi_codes = {row[1] for row in ssi_rows}

    assert "isb27" in vcb_codes
    assert any(code.startswith("bsb") for code in vcb_codes)
    assert any(code.startswith("cfb") for code in vcb_codes)

    assert any(code.startswith("isi") for code in bvh_codes)
    assert any(code.startswith("bsi") for code in bvh_codes)
    assert any(code.startswith("cfi") for code in bvh_codes)

    assert any(code.startswith("iss") for code in ssi_codes)
    assert any(code.startswith("bss") for code in ssi_codes)
    assert any(code.startswith("cfs") for code in ssi_codes)
    assert any(stmt == "note" and code.startswith("nos") for stmt, code in ssi_rows)


def test_open_ssi_shares_lookup_shapes_comma_parsing_and_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closed_count = 0
    responses_by_symbol: dict[str, list[dict[str, object]]] = {
        "FPT": [
            {
                "RepeatedInfo": [
                    {"Symbol": "OTHER", "ListedShare": "999"},
                    {"Symbol": "FPT", "ListedShare": "1,885,727,648"},
                ]
            }
        ],
        "VCB": [
            {
                "repeatedinfoList": [
                    {"Symbol": "vcb", "ListedShare": "5,589,091,262"},
                ]
            }
        ],
        "MISS": [{"RepeatedInfo": [{"Symbol": "OTHER", "ListedShare": "100"}]}],
        "EMPTY": [],
    }

    class FakeSsiClient:
        def __init__(self, base_url: str, consumer_id: str, consumer_secret: str) -> None:
            self.base_url = base_url
            self.consumer_id = consumer_id
            self.consumer_secret = consumer_secret

        def get_all_pages(self, path: str, params: Mapping[str, str]) -> list[dict[str, object]]:
            return responses_by_symbol[params["symbol"]]

        def close(self) -> None:
            nonlocal closed_count
            closed_count += 1

    monkeypatch.setattr(financials_sync_module, "SsiFcDataClient", FakeSsiClient)
    settings = Settings.from_env(
        {
            "DATABASE_URL": DEFAULT_TEST_DATABASE_URL,
            "SSI_CONSUMER_ID": "test-id",
            "SSI_CONSUMER_SECRET": "test-secret",
        }
    )

    with open_ssi_shares_lookup(settings) as lookup:
        assert lookup is not None
        assert lookup("FPT") == 1_885_727_648
        assert lookup("VCB") == 5_589_091_262
        assert lookup("MISS") is None
        assert lookup("EMPTY") is None
    assert closed_count == 1

    with pytest.raises(RuntimeError, match="boom"), open_ssi_shares_lookup(settings) as lookup:
        assert lookup is not None
        raise RuntimeError("boom")
    assert closed_count == 2


def test_open_ssi_shares_lookup_warns_on_partial_credentials(
    caplog: pytest.LogCaptureFixture,
) -> None:
    only_id = Settings.from_env(
        {
            "DATABASE_URL": DEFAULT_TEST_DATABASE_URL,
            "SSI_CONSUMER_ID": "only-id",
            "SSI_CONSUMER_SECRET": "",
        }
    )
    only_secret = Settings.from_env(
        {
            "DATABASE_URL": DEFAULT_TEST_DATABASE_URL,
            "SSI_CONSUMER_ID": "",
            "SSI_CONSUMER_SECRET": "only-secret",
        }
    )

    with caplog.at_level(logging.WARNING):
        with open_ssi_shares_lookup(only_id) as lookup_a:
            assert lookup_a is None
        with open_ssi_shares_lookup(only_secret) as lookup_b:
            assert lookup_b is None

    warnings = [r.message for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 2
    assert warnings[0].startswith("SSI_CONSUMER_SECRET is not set")
    assert warnings[1].startswith("SSI_CONSUMER_ID is not set")
    assert all("only-id" not in msg and "only-secret" not in msg for msg in warnings)

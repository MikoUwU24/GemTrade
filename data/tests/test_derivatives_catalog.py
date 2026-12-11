import datetime
import json
import os
from pathlib import Path

import httpx
import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL

from gemtrade_data.adapters.dnse_catalog import CatalogEntry, DnseCatalog, build_dnse_catalog
from gemtrade_data.adapters.dnse_client import DnseClient, DnseClientConfig
from gemtrade_data.cli import main
from gemtrade_data.config import Settings
from gemtrade_data.db.job_runs import JobOutcome, run_job
from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.jobs.derivatives_catalog import (
    CwDetailsError,
    future_details_for,
    futures_contract_month,
    read_cw_details,
    seed_derivatives,
    seed_groups,
    third_thursday,
)
from gemtrade_data.jobs.entrypoints import load_selected_instruments

FIXTURES = Path(__file__).parent / "fixtures" / "dnse_catalog"
SEEDS = Path(__file__).parent.parent / "seeds"
TODAY = datetime.date(2026, 11, 24)
CW_HEADER = (
    "symbol,underlying,issuer,exercise_price,conversion_ratio,maturity_date,last_trading_date"
)


def _catalog() -> DnseCatalog:
    def handler(request: httpx.Request) -> httpx.Response:
        params = request.url.params
        name = (
            "vn30"
            if params.get("indexName") == "VN30"
            else {"EW": "ew", "FU": "fu"}[params["securityGroupId"]]
        )
        return httpx.Response(
            200, json=json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
        )

    config = DnseClientConfig("https://dnse.test", "k", "s")
    return DnseCatalog(DnseClient(config, transport=httpx.MockTransport(handler)))


class StubCatalog:
    """Catalog with fixed answers, to vary what DNSE lists between runs."""

    def __init__(self, warrants: list[CatalogEntry]) -> None:
        self._warrants = warrants

    def covered_warrants(self) -> list[CatalogEntry]:
        return self._warrants

    def vn30_futures(self) -> list[CatalogEntry]:
        return _catalog().vn30_futures()

    def vn30_constituents(self) -> list[str]:
        return _catalog().vn30_constituents()


def _write_csv(tmp_path: Path, *rows: str, header: str = CW_HEADER) -> Path:
    path = tmp_path / "cw.csv"
    path.write_text("\n".join([header, *rows]) + "\n")
    return path


def _seed_base(conn: psycopg.Connection) -> None:
    stocks = [
        InstrumentInfo(symbol, "HOSE", symbol, "stock", 0) for symbol in ("VPB", "HPG", "ACB")
    ]
    upsert_instruments(conn, [*stocks, InstrumentInfo("VN30", "INDEX", "VN30", "index", 2)])


def test_third_thursday_across_year_boundary() -> None:
    assert third_thursday(2026, 12) == datetime.date(2026, 12, 17)
    assert third_thursday(2027, 1) == datetime.date(2027, 1, 21)
    assert third_thursday(2027, 3) == datetime.date(2027, 3, 18)
    assert third_thursday(2028, 6) == datetime.date(2028, 6, 15)


def test_contract_month_from_krx_code() -> None:
    assert futures_contract_month("41I1GC000") == datetime.date(2026, 12, 1)
    assert futures_contract_month("41I1H1000") == datetime.date(2027, 1, 1)
    assert futures_contract_month("41I1H3000") == datetime.date(2027, 3, 1)
    assert futures_contract_month("41I1J9000") == datetime.date(2029, 9, 1)
    assert futures_contract_month("41I1GA000") == datetime.date(2026, 10, 1)


def test_contract_month_rejects_unknown_code() -> None:
    with pytest.raises(ValueError, match="VN100F"):
        futures_contract_month("VN100F")


def test_future_details_for_vn30_contract() -> None:
    details = future_details_for("41I1H1000")

    assert details.underlying_index == "VN30"
    assert details.multiplier == 100000
    assert details.contract_month == datetime.date(2027, 1, 1)
    assert details.last_trading_date == datetime.date(2027, 1, 21)


def test_catalog_maps_fixtures() -> None:
    catalog = _catalog()

    warrants = {entry.symbol: entry for entry in catalog.covered_warrants()}
    assert warrants["CVPB2630"] == CatalogEntry("CVPB2630", "HOSE", "Chứng quyền VPB/ACBS/7M/127")
    assert [entry.symbol for entry in catalog.vn30_futures()] == [
        "41I1GC000",
        "41I1H1000",
        "41I1H3000",
        "41I1H6000",
    ]
    assert len(catalog.vn30_constituents()) == 30


def test_read_cw_details_names_missing_column(tmp_path: Path) -> None:
    path = _write_csv(tmp_path, header="symbol,underlying,issuer,exercise_price")

    with pytest.raises(CwDetailsError, match="conversion_ratio"):
        read_cw_details(path)


def test_read_cw_details_names_bad_row(tmp_path: Path) -> None:
    path = _write_csv(tmp_path, "CVPB2630,VPB,ACBS,abc,1.5,2027-01-01,2026-12-30")

    with pytest.raises(CwDetailsError, match=r"row 2.*CVPB2630.*exercise_price"):
        read_cw_details(path)


def test_example_csv_parses() -> None:
    rows = read_cw_details(SEEDS / "cw_details.example.csv")

    assert len(rows) == 2


@pytest.mark.db
def test_seed_derivatives_fills_catalog(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    _seed_base(db_conn)
    cw_file = _write_csv(tmp_path, "CVPB2630,VPB,ACBS,22000,1.5,2027-01-01,2026-12-30")

    outcome = seed_derivatives(db_conn, _catalog(), today=TODAY, cw_file=cw_file)

    assert outcome.status == "success"
    assert outcome.detail["warrants"] == 3
    assert outcome.detail["futures"] == 4
    cw = db_conn.execute(
        "SELECT i.kind, i.exchange, i.price_scale, d.underlying, d.exercise_price,"
        " d.conversion_ratio FROM instruments i JOIN cw_details d USING (symbol)"
        " WHERE symbol = 'CVPB2630'"
    ).fetchone()
    assert cw is not None
    assert cw[:4] == ("cw", "HOSE", 0, "VPB")
    assert cw[4] == 22000
    assert str(cw[5]) == "1.5000"
    future = db_conn.execute(
        "SELECT i.kind, i.exchange, i.price_scale, f.underlying_index, f.multiplier,"
        " f.last_trading_date FROM instruments i JOIN future_details f USING (symbol)"
        " WHERE symbol = '41I1GC000'"
    ).fetchone()
    assert future == ("future", "HNX", 1, "VN30", 100000, datetime.date(2026, 12, 17))


@pytest.mark.db
def test_seed_derivatives_rejects_unknown_symbol_and_underlying(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_base(db_conn)
    unknown_symbol = _write_csv(tmp_path, "CNOPE9999,VPB,ACBS,22000,1,2027-01-01,2026-12-30")
    with pytest.raises(CwDetailsError, match=r"row 2.*CNOPE9999"):
        seed_derivatives(db_conn, _catalog(), today=TODAY, cw_file=unknown_symbol)
    db_conn.rollback()
    _seed_base(db_conn)
    unknown_underlying = _write_csv(tmp_path, "CVPB2630,ZZZ,ACBS,22000,1,2027-01-01,2026-12-30")
    with pytest.raises(CwDetailsError, match=r"row 2.*ZZZ"):
        seed_derivatives(db_conn, _catalog(), today=TODAY, cw_file=unknown_underlying)


@pytest.mark.db
def test_seed_derivatives_expires_and_keeps_rows(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_base(db_conn)
    cw_file = _write_csv(
        tmp_path,
        "CVPB2630,VPB,ACBS,22000,1.5,2027-01-01,2026-12-30",
        "CHPG2634,HPG,LPBS,30000,2,2026-11-20,2026-11-20",
    )

    seed_derivatives(db_conn, _catalog(), today=TODAY, cw_file=cw_file)
    expired_future_day = datetime.date(2026, 12, 18)
    outcome = seed_derivatives(db_conn, _catalog(), today=expired_future_day)

    statuses = dict(db_conn.execute("SELECT symbol, status FROM instruments").fetchall())
    assert statuses["CHPG2634"] == "expired"
    assert statuses["CVPB2630"] == "listed"
    assert statuses["41I1GC000"] == "expired"
    assert statuses["41I1H1000"] == "listed"
    assert outcome.detail["expired"] == 1
    assert db_conn.execute("SELECT count(*) FROM future_details").fetchone() == (4,)


@pytest.mark.db
def test_seed_derivatives_is_idempotent(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    _seed_base(db_conn)
    cw_file = _write_csv(tmp_path, "CVPB2630,VPB,ACBS,22000,1.5,2027-01-01,2026-12-30")

    _seed_vn30_members(db_conn)

    def snapshot() -> list[tuple[object, ...]]:
        instruments = db_conn.execute(
            "SELECT i.symbol, i.status, d.exercise_price FROM instruments i"
            " LEFT JOIN cw_details d USING (symbol) ORDER BY 1"
        ).fetchall()
        groups = db_conn.execute("SELECT code, symbol FROM instrument_groups ORDER BY 1, 2")
        return [*instruments, *groups.fetchall()]

    seed_derivatives(db_conn, _catalog(), today=TODAY, cw_file=cw_file)
    seed_groups(db_conn, _catalog())
    first = snapshot()
    seed_derivatives(db_conn, _catalog(), today=TODAY, cw_file=cw_file)
    seed_groups(db_conn, _catalog())

    assert snapshot() == first


@pytest.mark.db
def test_vanished_cw_is_delisted_only_without_details(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_base(db_conn)
    cw_file = _write_csv(tmp_path, "CVPB2630,VPB,ACBS,22000,1.5,2027-01-01,2026-12-30")
    seed_derivatives(db_conn, _catalog(), today=TODAY, cw_file=cw_file)

    seed_derivatives(
        db_conn, StubCatalog([CatalogEntry("CHPG2634", "HOSE", "HPG warrant")]), today=TODAY
    )

    statuses = dict(db_conn.execute("SELECT symbol, status FROM instruments").fetchall())
    assert statuses["CVPB2630"] == "listed"
    assert statuses["CACB2515"] == "delisted"
    assert statuses["CHPG2634"] == "listed"


@pytest.mark.db
def test_seed_groups_replaces_members_and_builds_cw_groups(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_base(db_conn)
    upsert_instruments(
        db_conn,
        [
            InstrumentInfo(symbol, "HOSE", symbol, "stock", 0)
            for symbol in _catalog().vn30_constituents()
            if symbol not in {"VPB", "HPG", "ACB"}
        ],
    )
    cw_file = _write_csv(tmp_path, "CVPB2630,VPB,ACBS,22000,1.5,2027-01-01,2026-12-30")
    seed_derivatives(db_conn, _catalog(), today=TODAY, cw_file=cw_file)
    db_conn.execute("INSERT INTO instrument_groups (code, symbol) VALUES ('VN30', 'VN30')")

    outcome = seed_groups(db_conn, _catalog())

    members = {
        row[0] for row in db_conn.execute("SELECT symbol FROM instrument_groups WHERE code='VN30'")
    }
    assert len(members) == 30
    assert "VN30" not in members
    assert outcome.detail["vn30"] == 30
    assert db_conn.execute(
        "SELECT symbol FROM instrument_groups WHERE code = 'CW:VPB'"
    ).fetchall() == [("CVPB2630",)]
    seed_groups(db_conn, _catalog())
    assert db_conn.execute("SELECT count(*) FROM instrument_groups").fetchone() == (31,)


@pytest.mark.db
def test_continuous_futures_rolls_by_date(db_conn: psycopg.Connection) -> None:
    _seed_base(db_conn)
    seed_derivatives(db_conn, _catalog(), today=TODAY)

    def aliases(day: str) -> dict[str, str]:
        rows = db_conn.execute(
            "SELECT alias, symbol FROM continuous_futures_on(%s::date)", (day,)
        ).fetchall()
        return dict(rows)

    assert aliases("2026-12-17") == {"VN30F1M": "41I1GC000", "VN30F2M": "41I1H1000"}
    assert aliases("2026-12-18") == {"VN30F1M": "41I1H1000", "VN30F2M": "41I1H3000"}
    assert aliases("2027-01-22") == {"VN30F1M": "41I1H3000", "VN30F2M": "41I1H6000"}
    today_rows = db_conn.execute("SELECT alias FROM continuous_futures ORDER BY alias").fetchall()
    assert today_rows == [("VN30F1M",), ("VN30F2M",)]


@pytest.mark.db
def test_cli_seed_groups_fails_when_constituents_are_missing(
    db_conn: psycopg.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed_base(db_conn)
    db_conn.commit()
    monkeypatch.setenv(
        "DATABASE_URL", os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    )

    derivatives_code = main(["seed-derivatives"], catalog_factory=lambda _settings: _catalog())
    groups_code = main(["seed-groups"], catalog_factory=lambda _settings: _catalog())

    assert derivatives_code == 0
    assert groups_code == 1
    jobs = dict(db_conn.execute("SELECT job, status FROM job_runs").fetchall())
    assert jobs == {"seed_derivatives": "success", "seed_groups": "failed"}
    assert db_conn.execute("SELECT count(*) FROM future_details").fetchone() == (4,)


@pytest.mark.db
def test_daily_history_selection_skips_cw_and_futures(db_conn: psycopg.Connection) -> None:
    _seed_base(db_conn)
    seed_derivatives(db_conn, _catalog(), today=TODAY)

    selected = {i.symbol for i in load_selected_instruments(db_conn, None)}

    assert selected == {"VPB", "HPG", "ACB", "VN30"}


@pytest.mark.live
@pytest.mark.skipif(not os.environ.get("DNSE_API_KEY"), reason="DNSE_API_KEY not set")
def test_live_catalog_shapes() -> None:
    catalog = build_dnse_catalog(Settings.from_env(dict(os.environ)))

    assert len(catalog.covered_warrants()) > 100
    assert all(f.symbol.startswith("41I1") for f in catalog.vn30_futures())
    assert len(catalog.vn30_constituents()) == 30


class FixedConstituents(StubCatalog):
    def __init__(self, constituents: list[str]) -> None:
        super().__init__([])
        self._constituents = constituents

    def vn30_constituents(self) -> list[str]:
        return self._constituents


def _seed_vn30_members(conn: psycopg.Connection) -> None:
    upsert_instruments(
        conn,
        [
            InstrumentInfo(symbol, "HOSE", symbol, "stock", 0)
            for symbol in _catalog().vn30_constituents()
            if symbol not in {"VPB", "HPG", "ACB"}
        ],
    )


@pytest.mark.db
@pytest.mark.parametrize("constituents", [[], ["VPB", "HPG"]])
def test_seed_groups_refuses_implausible_constituents(
    db_conn: psycopg.Connection, constituents: list[str]
) -> None:
    _seed_base(db_conn)
    _seed_vn30_members(db_conn)
    seed_groups(db_conn, _catalog())

    with pytest.raises(ValueError, match=r"left unchanged"):
        seed_groups(db_conn, FixedConstituents(constituents))

    assert db_conn.execute(
        "SELECT count(*) FROM instrument_groups WHERE code = 'VN30'"
    ).fetchone() == (30,)


@pytest.mark.db
def test_continuous_futures_history_ignores_current_status(db_conn: psycopg.Connection) -> None:
    _seed_base(db_conn)
    seed_derivatives(db_conn, _catalog(), today=datetime.date(2026, 12, 18))

    rows = db_conn.execute("SELECT alias, symbol FROM continuous_futures_on('2026-12-10')")

    assert dict(rows.fetchall()) == {"VN30F1M": "41I1GC000", "VN30F2M": "41I1H1000"}


def test_read_cw_details_short_row_names_column(tmp_path: Path) -> None:
    path = tmp_path / "cw.csv"
    path.write_text(CW_HEADER + "\nCVPB2630,VPB,ACBS\n")

    with pytest.raises(CwDetailsError, match=r"row 2.*CVPB2630.*exercise_price"):
        read_cw_details(path)


@pytest.mark.db
def test_bad_csv_writes_nothing(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    _seed_base(db_conn)
    path = _write_csv(tmp_path, "CVPB2630,VPB,ACBS,abc,1,2027-01-01,2026-12-30")

    with pytest.raises(CwDetailsError):
        seed_derivatives(db_conn, _catalog(), today=TODAY, cw_file=path)

    assert db_conn.execute("SELECT count(*) FROM instruments WHERE kind = 'cw'").fetchone() == (0,)


@pytest.mark.db
def test_delisted_cw_reappearing_is_listed_again(db_conn: psycopg.Connection) -> None:
    _seed_base(db_conn)
    seed_derivatives(db_conn, _catalog(), today=TODAY)
    seed_derivatives(
        db_conn, StubCatalog([CatalogEntry("CHPG2634", "HOSE", "HPG warrant")]), today=TODAY
    )
    assert db_conn.execute(
        "SELECT status FROM instruments WHERE symbol = 'CVPB2630'"
    ).fetchone() == ("delisted",)

    seed_derivatives(db_conn, _catalog(), today=TODAY)

    assert db_conn.execute(
        "SELECT status FROM instruments WHERE symbol = 'CVPB2630'"
    ).fetchone() == ("listed",)


@pytest.mark.db
def test_failed_seed_groups_rolls_back_both_replacements(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_base(db_conn)
    _seed_vn30_members(db_conn)
    cw_file = _write_csv(tmp_path, "CVPB2630,VPB,ACBS,22000,1.5,2027-01-01,2026-12-30")
    seed_derivatives(db_conn, _catalog(), today=TODAY, cw_file=cw_file)
    db_conn.execute(
        "INSERT INTO instrument_groups (code, symbol) VALUES ('VN30', 'CVPB2630'), "
        "('CW:OLD', 'CHPG2634')"
    )
    db_conn.commit()
    before = db_conn.execute("SELECT code, symbol FROM instrument_groups ORDER BY 1, 2").fetchall()

    def replace_then_fail() -> JobOutcome:
        seed_groups(db_conn, _catalog())
        raise RuntimeError("boom after both replacements")

    with pytest.raises(RuntimeError, match="boom"):
        run_job(db_conn, "seed_groups", "all", replace_then_fail)

    after = db_conn.execute("SELECT code, symbol FROM instrument_groups ORDER BY 1, 2").fetchall()
    assert after == before


@pytest.mark.db
def test_cw_groups_rebuilt_and_skip_expired(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    _seed_base(db_conn)
    _seed_vn30_members(db_conn)
    cw_file = _write_csv(
        tmp_path,
        "CVPB2630,VPB,ACBS,22000,1.5,2027-01-01,2026-12-30",
        "CHPG2634,HPG,LPBS,30000,2,2026-11-20,2026-11-20",
    )
    seed_derivatives(db_conn, _catalog(), today=TODAY, cw_file=cw_file)
    db_conn.execute("INSERT INTO instrument_groups (code, symbol) VALUES ('CW:OLD', 'CACB2515')")

    seed_groups(db_conn, _catalog())

    rows = db_conn.execute(
        "SELECT code, symbol FROM instrument_groups WHERE starts_with(code, 'CW:') ORDER BY 1"
    ).fetchall()
    assert rows == [("CW:VPB", "CVPB2630")]


@pytest.mark.db
def test_ingest_selection_explains_cw_has_no_daily_history(db_conn: psycopg.Connection) -> None:
    _seed_base(db_conn)
    seed_derivatives(db_conn, _catalog(), today=TODAY)

    with pytest.raises(ValueError, match="no daily history"):
        load_selected_instruments(db_conn, ["VPB", "CVPB2630"])

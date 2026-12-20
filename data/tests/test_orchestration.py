import datetime
import os
from collections.abc import Callable, Iterator
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import MagicMock

import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, TRUNCATE_SQL, RangedFakeSource
from dagster import AssetKey, ExecuteInProcessResult, Failure, materialize

from gemtrade_data.adapters.base import HistoricalSource, RawRecord, SourceAuthError
from gemtrade_data.adapters.corporate_events import CorporateEventSource
from gemtrade_data.adapters.dnse_catalog import CatalogEntry, DerivativesCatalogSource
from gemtrade_data.config import Settings
from gemtrade_data.contracts._generated import InternalJobResult
from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.db.repo import upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.jobs.financials_sync import DEFAULT_MAX_SYMBOLS, SyncOptions
from gemtrade_data.orchestration import assets as assets_module
from gemtrade_data.orchestration.assets import (
    ACCOUNT_ASSETS,
    FUNDAMENTALS_ASSETS,
    FUNDAMENTALS_GROUP,
    PREOPEN_ASSETS,
    SCREENER_ASSETS,
    SCREENER_GROUP,
)
from gemtrade_data.orchestration.assets import EOD_ASSETS as EOD_ASSET_DEFS
from gemtrade_data.orchestration.checks import EOD_CHECKS
from gemtrade_data.orchestration.definitions import defs

VN_TIMEZONE = datetime.timezone(datetime.timedelta(hours=7))
RUN_TIME = datetime.datetime(2026, 11, 24, 16, 0, tzinfo=VN_TIMEZONE)
HOLIDAY = datetime.date(2026, 11, 20)
HISTORY_DAYS = 40
PRICE = 100
CATALOG_ASSETS = {"derivatives_catalog", "instrument_groups"}
EOD_ASSETS = {
    "instruments",
    "ohlcv_1d",
    "trading_calendar",
    "futures_daily_bars",
    "indicators_daily",
    "gold_parquet",
    "alerts_1d",
    "corporate_actions_postcheck",
    "foreign_flows_daily",
    "trading_mark_to_market",
    "trading_ledger_reconcile",
    "trading_conditional_expiry",
    "trading_calendar_reminders",
    "portfolio_nav",
    "season_standings",
    "volume_profiles",
    *CATALOG_ASSETS,
}


VN30_SYMBOLS = [f"S{number:02d}" for number in range(30)]


@pytest.fixture(autouse=True)
def _wipe_committed_rows(request: pytest.FixtureRequest) -> Iterator[None]:
    """These tests commit (run_job and the catalog asset do), so the db_conn rollback cannot
    undo them. Left behind, the S00..S29 instruments join the VN30 group the TS api suite reads.
    """
    yield
    if request.node.get_closest_marker("db") is None:
        return
    url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    with psycopg.connect(url, autocommit=True, connect_timeout=3) as conn:
        row = conn.execute("SELECT current_database()").fetchone()
        if row is not None and row[0] == "gemtrade_test":
            conn.execute(TRUNCATE_SQL)


class EmptyCatalog:
    """DNSE lists no CW or futures and 30 VN30 symbols; the catalog assets still record jobs."""

    def covered_warrants(self) -> list[CatalogEntry]:
        return []

    def vn30_futures(self) -> list[CatalogEntry]:
        return []

    def vn30_constituents(self) -> list[str]:
        return VN30_SYMBOLS


class FakeGemtrade:
    """Same interface as GemtradeResource, wired to the test DB, a fake source and a fixed clock."""

    def __init__(self, source: HistoricalSource, bronze_dir: Path) -> None:
        self._source = source
        self._settings = Settings.from_env(
            {
                "DATABASE_URL": os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL),
                "BRONZE_URI": str(bronze_dir),
                "GOLD_URI": f"file://{bronze_dir / 'gold'}",
                "SOURCE_DELAY_SEC": "0",
            }
        )

    def connect(self) -> psycopg.Connection:
        return psycopg.connect(self._settings.database_url, autocommit=False)

    def settings(self) -> Settings:
        return self._settings

    def source(self) -> HistoricalSource:
        return self._source

    def catalog(self) -> DerivativesCatalogSource:
        # Stored as cw so the daily refresh (stock/etf/index only) does not fetch them.
        with self.connect() as conn:
            upsert_instruments(conn, [InstrumentInfo(s, "HOSE", s, "cw", 0) for s in VN30_SYMBOLS])
        return EmptyCatalog()

    def now(self) -> datetime.datetime:
        return RUN_TIME

    def foreign_fetch(self) -> Callable[[str, datetime.date], None]:
        return lambda symbol, day: None

    def secdefs(self) -> "FakeSecdefs":
        return FakeSecdefs()

    def trading_jobs(self) -> "FakeTradingJobs":
        return FakeTradingJobs()

    def corporate_sources(self) -> list[CorporateEventSource]:
        return []

    def publish_notification(self, user_id: str, notif_id: str, notif_type: str) -> None:
        return None

    def publish_alert_changed(self, alert_id: str, op: str) -> None:
        return None


class FakeSecdefs:
    def fetch(self, symbol: str) -> dict[str, object] | None:
        return {"symbol": symbol, "basicPrice": 46.85, "ceilingPrice": 50.1, "floorPrice": 43.6}


def _stock(symbol: str) -> InstrumentInfo:
    return InstrumentInfo(symbol, "HOSE", f"{symbol} Corp", "stock", 0)


def _records(skip: datetime.date | None = None) -> list[RawRecord]:
    days = [RUN_TIME.date() - datetime.timedelta(days=offset) for offset in range(HISTORY_DAYS)]
    return [
        {
            "date": day.isoformat(),
            "open": PRICE,
            "high": PRICE,
            "low": PRICE,
            "close": PRICE,
            "volume": 100,
        }
        for day in sorted(days)
        if day != skip
    ]


def _materialize(source: HistoricalSource, bronze_dir: Path) -> ExecuteInProcessResult:
    return materialize(
        [*EOD_ASSET_DEFS, *EOD_CHECKS],
        resources={"gemtrade": FakeGemtrade(source, bronze_dir)},
        raise_on_error=False,
    )


def _materialized(result: ExecuteInProcessResult) -> set[str]:
    return {
        event.asset_key.to_user_string()
        for event in result.get_asset_materialization_events()
        if event.asset_key is not None
    }


def _check_passed(result: ExecuteInProcessResult, check_name: str) -> bool:
    evaluations = [
        evaluation
        for evaluation in result.get_asset_check_evaluations()
        if evaluation.check_name == check_name
    ]
    assert len(evaluations) == 1
    return evaluations[0].passed


def test_eod_postcheck_depends_on_ohlcv_1d() -> None:
    postcheck = next(
        asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("corporate_actions_postcheck")
    )
    assert AssetKey("ohlcv_1d") in postcheck.dependency_keys


@pytest.mark.db
@pytest.mark.parametrize(("minute", "expected"), [(29, []), (30, ["FPT"])])
def test_foreign_flows_after_ohlcv_starts_at_1530_vn(
    db_conn: psycopg.Connection, tmp_path: Path, minute: int, expected: list[str]
) -> None:
    asset = next(item for item in EOD_ASSET_DEFS if item.key == AssetKey("foreign_flows_daily"))
    assert asset.dependency_keys == {AssetKey("ohlcv_1d")}
    calls = []

    class ScheduledRun(FakeGemtrade):
        def now(self) -> datetime.datetime:
            return RUN_TIME.replace(hour=15, minute=minute).astimezone(datetime.UTC)

        def foreign_fetch(self) -> Callable[[str, datetime.date], None]:
            return lambda symbol, day: calls.append(symbol)

    upsert_instruments(db_conn, [_stock("FPT")])
    db_conn.commit()
    result = materialize(
        [asset], resources={"gemtrade": ScheduledRun(RangedFakeSource({}), tmp_path)}
    )
    assert result.success
    assert calls == expected
    assert db_conn.execute(
        "SELECT partition, status FROM job_runs WHERE job='foreign_flows'"
    ).fetchall() == [(RUN_TIME.date().isoformat(), "success")]


def test_futures_daily_bars_runs_after_ohlcv_1d() -> None:
    futures = next(asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("futures_daily_bars"))
    indicators = next(
        asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("indicators_daily")
    )
    assert AssetKey("ohlcv_1d") in futures.dependency_keys
    assert AssetKey("trading_calendar") in futures.dependency_keys
    assert AssetKey("futures_daily_bars") in indicators.dependency_keys


def test_trading_mark_to_market_between_futures_bars_and_reconcile() -> None:
    """trading_mark_to_market runs after futures_daily_bars and before trading_ledger_reconcile."""
    mtm = next(asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("trading_mark_to_market"))
    reconcile = next(
        asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("trading_ledger_reconcile")
    )
    assert AssetKey("futures_daily_bars") in mtm.dependency_keys
    assert AssetKey("trading_mark_to_market") in reconcile.dependency_keys


def test_trading_conditional_expiry_runs_after_reconcile_in_nightly_eod() -> None:
    """expire-conditional-orders (BR-137) runs in the EOD group after the ledger reconcile."""
    expiry = next(
        asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("trading_conditional_expiry")
    )
    assert expiry.dependency_keys == {AssetKey("trading_ledger_reconcile")}
    assert expiry.group_names_by_key[AssetKey("trading_conditional_expiry")] == "eod"
    eod_job = defs.resolve_job_def("nightly_eod")
    assert AssetKey("trading_conditional_expiry") in eod_job.asset_layer.executable_asset_keys
    defs.get_repository_def().load_all_definitions()


def test_trading_calendar_reminders_runs_after_calendar_and_reconcile() -> None:
    """calendar-reminders (BR-129) needs the refreshed calendar and runs after the reconcile."""
    reminders = next(
        asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("trading_calendar_reminders")
    )
    assert reminders.dependency_keys == {
        AssetKey("trading_calendar"),
        AssetKey("trading_ledger_reconcile"),
    }
    assert reminders.group_names_by_key[AssetKey("trading_calendar_reminders")] == "eod"
    eod_job = defs.resolve_job_def("nightly_eod")
    assert AssetKey("trading_calendar_reminders") in eod_job.asset_layer.executable_asset_keys
    defs.get_repository_def().load_all_definitions()


def test_portfolio_nav_depends_on_trading_ledger_reconcile() -> None:
    nav = next(asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("portfolio_nav"))
    assert AssetKey("trading_ledger_reconcile") in nav.dependency_keys
    eod_job = defs.resolve_job_def("nightly_eod")
    assert AssetKey("portfolio_nav") in eod_job.asset_layer.executable_asset_keys


def test_season_standings_depends_on_portfolio_nav() -> None:
    standings = next(asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("season_standings"))
    assert AssetKey("portfolio_nav") in standings.dependency_keys
    eod_job = defs.resolve_job_def("nightly_eod")
    assert AssetKey("season_standings") in eod_job.asset_layer.executable_asset_keys


def test_alerts_1d_depends_on_indicators_daily_and_futures_daily_bars() -> None:
    alerts = next(asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("alerts_1d"))
    assert AssetKey("indicators_daily") in alerts.dependency_keys
    assert AssetKey("futures_daily_bars") in alerts.dependency_keys


def test_gold_parquet_depends_on_indicators_daily() -> None:
    gold = next(asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("gold_parquet"))
    assert AssetKey("indicators_daily") in gold.dependency_keys
    eod_job = defs.resolve_job_def("nightly_eod")
    assert AssetKey("gold_parquet") in eod_job.asset_layer.executable_asset_keys


def test_alerts_housekeeping_is_in_preopen_job() -> None:
    housekeeping = next(
        asset for asset in PREOPEN_ASSETS if asset.key == AssetKey("alerts_housekeeping")
    )
    assert AssetKey("trading_instrument_expiry") in housekeeping.dependency_keys
    preopen_job = defs.resolve_job_def("preopen_reference")
    assert AssetKey("alerts_housekeeping") in preopen_job.asset_layer.executable_asset_keys


def test_definitions_load() -> None:
    job = defs.resolve_job_def("nightly_eod")
    schedule = defs.resolve_schedule_def("nightly_eod_schedule")

    assert {key.to_user_string() for key in job.asset_layer.executable_asset_keys} == EOD_ASSETS
    assert schedule.cron_schedule == "0 16 * * 1-5"
    assert schedule.execution_timezone == "Asia/Ho_Chi_Minh"
    assert {check.name for check in defs.resolve_asset_graph().asset_check_keys} == {
        "ohlc_valid",
        "no_bars_on_non_trading_days",
        "rows_match_ohlcv",
        "us_calendar_freshness",
        "international_calendar_freshness",
    }
    preopen = defs.resolve_schedule_def("preopen_reference_schedule")
    assert preopen.cron_schedule == "0 6 * * 1-5"
    assert preopen.execution_timezone == "Asia/Ho_Chi_Minh"
    preopen_job = defs.resolve_job_def("preopen_reference")
    assert {key.to_user_string() for key in preopen_job.asset_layer.executable_asset_keys} == {
        "reference_prices",
        "trading_settle_t2",
        "trading_corporate_actions",
        "trading_instrument_expiry",
        "alerts_housekeeping",
    }
    corp_sync = defs.resolve_schedule_def("corporate_actions_sync_schedule")
    assert corp_sync.cron_schedule == "30 5 * * 1-5"
    assert corp_sync.execution_timezone == "Asia/Ho_Chi_Minh"
    corp_job = defs.resolve_job_def("corporate_actions")
    assert {key.to_user_string() for key in corp_job.asset_layer.executable_asset_keys} == {
        "corporate_actions_sync"
    }
    financials_schedule = defs.resolve_schedule_def("financials_sync_schedule")
    assert financials_schedule.cron_schedule == "0 19 * * *"
    assert financials_schedule.execution_timezone == "Asia/Ho_Chi_Minh"
    financials_job = defs.resolve_job_def("financials_sync")
    assert {key.to_user_string() for key in financials_job.asset_layer.executable_asset_keys} == {
        "financial_statements"
    }
    asset_graph = defs.resolve_asset_graph()
    assert asset_graph.get(AssetKey("financial_statements")).group_name == FUNDAMENTALS_GROUP
    assert FUNDAMENTALS_GROUP == "fundamentals"
    screener_schedule = defs.resolve_schedule_def("screener_build_schedule")
    assert screener_schedule.cron_schedule == "30 20 * * 1-5"
    assert screener_schedule.execution_timezone == "Asia/Ho_Chi_Minh"
    screener_job = defs.resolve_job_def("screener_build")
    assert {key.to_user_string() for key in screener_job.asset_layer.executable_asset_keys} == {
        "screener_snapshot",
        "screen_diff",
    }
    assert asset_graph.get(AssetKey("screener_snapshot")).group_name == SCREENER_GROUP
    assert asset_graph.get(AssetKey("screen_diff")).group_name == SCREENER_GROUP
    assert asset_graph.get(AssetKey("screen_diff")).parent_keys == {AssetKey("screener_snapshot")}
    assert SCREENER_GROUP == "screener"
    # The code server loads every job; a job named like one of its assets only fails here.
    defs.get_repository_def().load_all_definitions()


def test_financial_statements_asset_invokes_sync_financials_and_records_metadata(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    captured: list[SyncOptions] = []

    def fake_sync(conn: object, source: object, bronze: object, options: SyncOptions) -> JobOutcome:
        captured.append(options)
        return JobOutcome(
            rows=42,
            status="success",
            detail={
                "symbols_ok": 2,
                "symbols_empty": 0,
                "symbols_failed": [],
                "failures": {},
                "stopped_early": False,
                "ssi_cross_check": "skipped",
                "share_mismatches": [],
            },
        )

    monkeypatch.setattr(assets_module, "sync_financials", fake_sync)
    gemtrade = FakeGemtrade(RangedFakeSource({}), tmp_path)
    gemtrade.connect = lambda: nullcontext(object())  # type: ignore[method-assign, assignment]

    result = materialize(
        FUNDAMENTALS_ASSETS,
        resources={"gemtrade": gemtrade},
        raise_on_error=False,
    )

    assert result.success
    assert len(captured) == 1
    assert captured[0].max_symbols == DEFAULT_MAX_SYMBOLS == 250
    assert captured[0].symbols is None
    assert captured[0].run_id
    assert captured[0].ssi_shares is None
    mat = result.asset_materializations_for_node("financial_statements")[0]
    assert mat.metadata["rows"].value == 42
    assert mat.metadata["status"].value == "success"
    assert mat.metadata["symbols_ok"].value == 2
    assert mat.metadata["ssi_cross_check"].value == "skipped"


def test_screen_diff_asset_calls_trading_jobs_with_latest_as_of(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    latest_date = datetime.date(2030, 4, 2)
    called: list[tuple[str, datetime.date]] = []

    class RecordingJobs:
        def run(self, name: str, trading_date: datetime.date) -> InternalJobResult:
            called.append((name, trading_date))
            return InternalJobResult.model_validate(
                {
                    "job": name,
                    "tradingDate": trading_date.isoformat(),
                    "status": "success",
                    "rows": 1,
                    "detail": {
                        "asOf": trading_date.isoformat(),
                        "previousAsOf": "2030-04-01",
                        "screensChecked": 1,
                        "notificationsSent": 1,
                    },
                }
            )

    monkeypatch.setattr(assets_module, "_latest_screener_as_of", lambda _conn, _fb: latest_date)
    monkeypatch.setattr(
        assets_module,
        "build_screener",
        lambda _settings: JobOutcome(
            rows=10,
            status="success",
            detail={"as_of": latest_date.isoformat(), "failed_nodes": []},
        ),
    )
    monkeypatch.setattr(
        assets_module,
        "run_recorded",
        lambda _conn, _job, _partition, work: work(),
    )

    gemtrade = FakeGemtrade(RangedFakeSource({}), tmp_path)
    gemtrade.connect = lambda: nullcontext(object())  # type: ignore[method-assign, assignment]
    gemtrade.trading_jobs = lambda: RecordingJobs()  # type: ignore[method-assign, assignment]

    result = materialize(
        SCREENER_ASSETS,
        resources={"gemtrade": gemtrade},
        raise_on_error=False,
    )

    assert result.success
    assert _materialized(result) == {"screener_snapshot", "screen_diff"}
    assert called == [("screen-diff", latest_date)]


def test_financial_statements_asset_fails_when_sync_returns_failed(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def fake_sync(conn: object, source: object, bronze: object, options: SyncOptions) -> JobOutcome:
        return JobOutcome(
            rows=0,
            status="failed",
            detail={
                "symbols_ok": 0,
                "symbols_empty": 0,
                "symbols_failed": ["FPT"],
                "failures": {"FPT": "down"},
                "stopped_early": False,
                "ssi_cross_check": "skipped",
                "share_mismatches": [],
            },
        )

    monkeypatch.setattr(assets_module, "sync_financials", fake_sync)
    gemtrade = FakeGemtrade(RangedFakeSource({}), tmp_path)
    gemtrade.connect = lambda: nullcontext(object())  # type: ignore[method-assign, assignment]

    result = materialize(
        FUNDAMENTALS_ASSETS,
        resources={"gemtrade": gemtrade},
        raise_on_error=False,
    )

    assert not result.success
    [failure] = result.get_step_failure_events()
    user_failure = failure.step_failure_data.user_failure_data
    assert user_failure is not None
    assert user_failure.metadata["symbols_failed"].value == ["FPT"]


class FakeTradingJobs:
    def __init__(self, *, fail_on: str | None = None) -> None:
        self.calls: list[tuple[str, datetime.date]] = []
        self._fail_on = fail_on

    def run(self, name: str, trading_date: datetime.date) -> InternalJobResult:
        self.calls.append((name, trading_date))
        status = "failed" if name == self._fail_on else "success"
        return InternalJobResult.model_validate(
            {
                "job": name,
                "tradingDate": trading_date.isoformat(),
                "status": status,
                "rows": 1,
                "detail": {"ok": status == "success"},
            }
        )


@pytest.mark.db
def test_preopen_trading_assets_run_in_order_and_stop_on_failure(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    db_conn.commit()
    jobs = FakeTradingJobs()
    gemtrade = FakeGemtrade(RangedFakeSource({}), tmp_path)
    gemtrade.trading_jobs = lambda: jobs  # type: ignore[attr-defined]
    trading_assets = [a for a in PREOPEN_ASSETS if a.key.to_user_string().startswith("trading_")]
    result = materialize(
        trading_assets,
        resources={"gemtrade": gemtrade},
        raise_on_error=False,
    )
    assert result.success
    assert jobs.calls == [
        ("settle-t2", RUN_TIME.date()),
        ("apply-corporate-actions", RUN_TIME.date()),
        ("expire-instruments", RUN_TIME.date()),
    ]
    recorded = {row[0] for row in db_conn.execute("SELECT job FROM job_runs").fetchall()}
    assert {
        "trading_settle_t2",
        "trading_apply_corporate_actions",
        "trading_expire_instruments",
    } <= recorded

    failing_jobs = FakeTradingJobs(fail_on="settle-t2")
    gemtrade.trading_jobs = lambda: failing_jobs  # type: ignore[attr-defined]
    failed = materialize(
        trading_assets,
        resources={"gemtrade": gemtrade},
        raise_on_error=False,
    )
    assert not failed.success
    assert failing_jobs.calls == [("settle-t2", RUN_TIME.date())]


@pytest.mark.db
def test_preopen_reference_prices_are_seeded_for_the_run_date(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    upsert_instruments(db_conn, [_stock("FPT")])
    db_conn.commit()
    result = materialize(
        PREOPEN_ASSETS,
        resources={"gemtrade": FakeGemtrade(RangedFakeSource({}), tmp_path)},
        raise_on_error=False,
    )
    assert result.success
    rows = db_conn.execute("SELECT symbol, trading_date, ref FROM reference_prices").fetchall()
    assert rows == [("FPT", RUN_TIME.date(), 46850)]


@pytest.mark.db
def test_nightly_materializes_in_order(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    db_conn.commit()
    source = RangedFakeSource({"FPT": _records()}, instruments=[_stock("FPT")])

    result = _materialize(source, tmp_path)

    assert result.success
    assert _materialized(result) == EOD_ASSETS
    jobs = [row[0] for row in db_conn.execute("SELECT job FROM job_runs ORDER BY id")]
    assert jobs[0] == "seed_instruments"
    assert jobs.index("seed_derivatives") < jobs.index("seed_groups")
    assert jobs.index("refresh_daily") < jobs.index("futures_daily_bars")
    assert jobs.index("refresh_daily") < jobs.index("foreign_flows")
    assert jobs.index("build_calendar") < jobs.index("futures_daily_bars")
    assert jobs.index("futures_daily_bars") < jobs.index("compute_indicators")
    assert jobs.index("compute_indicators") < jobs.index("gold_parquet")
    assert jobs.index("futures_daily_bars") < jobs.index("trading_mark_to_market")
    assert jobs.index("trading_mark_to_market") < jobs.index("trading_reconcile_ledger")
    assert jobs.index("trading_reconcile_ledger") < jobs.index("portfolio_nav")
    assert jobs.index("portfolio_nav") < jobs.index("season_standings")
    assert set(jobs) == {
        "seed_instruments",
        "seed_derivatives",
        "seed_groups",
        "refresh_daily",
        "build_calendar",
        "futures_daily_bars",
        "compute_indicators",
        "gold_parquet",
        "alerts_1d",
        "corporate_actions_postcheck",
        "foreign_flows",
        "trading_mark_to_market",
        "trading_reconcile_ledger",
        "trading_expire_conditional_orders",
        "trading_calendar_reminders",
        "portfolio_nav",
        "season_standings",
        "compute_volume_profiles",
    }
    assert all(
        _check_passed(result, name)
        for name in ("ohlc_valid", "no_bars_on_non_trading_days", "rows_match_ohlcv")
    )


@pytest.mark.db
def test_partial_refresh_still_computes_indicators(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    db_conn.commit()
    source = RangedFakeSource(
        {"FPT": _records()},
        instruments=[_stock("FPT"), _stock("BAD")],
        fetch_errors={"BAD": ValueError("fake parse outage for BAD")},
    )

    result = _materialize(source, tmp_path)

    assert result.success
    refresh = result.asset_materializations_for_node("ohlcv_1d")[0]
    assert refresh.metadata["status"].value == "partial"
    assert refresh.metadata["symbols_failed"].value == ["BAD"]
    assert "indicators_daily" in _materialized(result)
    row = db_conn.execute("SELECT count(*) FROM indicators_daily").fetchone()
    assert row is not None and row[0] > 0


@pytest.mark.db
def test_failed_refresh_stops_downstream(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    db_conn.commit()
    source = RangedFakeSource(
        {"FPT": _records()},
        instruments=[_stock("FPT")],
        fetch_errors={"FPT": SourceAuthError("fake credentials rejected")},
    )

    result = _materialize(source, tmp_path)

    assert not result.success
    assert _materialized(result) - CATALOG_ASSETS == {"instruments"}
    assert AssetKey("indicators_daily") not in {
        event.asset_key for event in result.get_asset_materialization_events()
    }
    statuses = dict(db_conn.execute("SELECT job, status FROM job_runs").fetchall())
    assert statuses["seed_instruments"] == "success"
    assert statuses["refresh_daily"] == "failed"


@pytest.mark.db
def test_every_symbol_failed_stops_downstream(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    db_conn.commit()
    source = RangedFakeSource(
        {"FPT": _records()},
        instruments=[_stock("FPT")],
        fetch_errors={"FPT": ValueError("fake parse outage for FPT")},
    )

    result = _materialize(source, tmp_path)

    assert not result.success
    assert _materialized(result) - CATALOG_ASSETS == {"instruments"}
    [failure] = result.get_step_failure_events()
    user_failure = failure.step_failure_data.user_failure_data
    assert user_failure is not None
    assert user_failure.metadata["symbols_failed"].value == ["FPT"]
    assert "FPT" in user_failure.metadata["failures"].value
    statuses = dict(db_conn.execute("SELECT job, status FROM job_runs").fetchall())
    assert statuses["seed_instruments"] == "success"
    assert statuses["refresh_daily"] == "failed"


@pytest.mark.db
def test_quality_check_fails_on_bad_bar(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    upsert_instruments(db_conn, [_stock("OLD")])
    upsert_daily_bars(db_conn, [DailyBar("OLD", HOLIDAY, PRICE, PRICE, PRICE, PRICE, 1, "fake")])
    db_conn.commit()
    source = RangedFakeSource({"FPT": _records(skip=HOLIDAY)}, instruments=[_stock("FPT")])

    result = _materialize(source, tmp_path)

    assert result.success
    assert _check_passed(result, "no_bars_on_non_trading_days") is False
    row = db_conn.execute("SELECT count(*) FROM ohlcv_1d WHERE date = %s", (HOLIDAY,)).fetchone()
    assert row is not None and row[0] == 1


@pytest.mark.db
def test_eod_checks_stay_green_with_futures_rows_in_dagster(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    future_symbol = "S7DA"
    upsert_instruments(db_conn, [InstrumentInfo(future_symbol, "HNX", "VN30 Future", "future", 1)])
    db_conn.execute(
        """
        INSERT INTO ohlcv_1m (symbol, ts, open, high, low, close, volume)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        """,
        (
            future_symbol,
            datetime.datetime.combine(RUN_TIME.date(), datetime.time(14, 45), tzinfo=VN_TIMEZONE),
            13000,
            13100,
            12950,
            13050,
            250,
        ),
    )
    db_conn.commit()
    source = RangedFakeSource({"FPT": _records()}, instruments=[_stock("FPT")])

    result = _materialize(source, tmp_path)

    assert result.success
    assert all(
        _check_passed(result, name)
        for name in ("ohlc_valid", "no_bars_on_non_trading_days", "rows_match_ohlcv")
    )
    bar = db_conn.execute(
        "SELECT open, high, low, close, volume FROM ohlcv_1d WHERE symbol = %s AND date = %s",
        (future_symbol, RUN_TIME.date()),
    ).fetchone()
    assert bar == (13000, 13100, 12950, 13050, 250)
    ind = db_conn.execute(
        "SELECT count(*) FROM indicators_daily WHERE symbol = %s AND date = %s",
        (future_symbol, RUN_TIME.date()),
    ).fetchone()
    assert ind == (1,)


def test_news_assets_and_schedules() -> None:
    news_fetch_schedule = defs.resolve_schedule_def("news_fetch_schedule")
    assert news_fetch_schedule.cron_schedule == "*/15 * * * *"
    assert news_fetch_schedule.execution_timezone == "Asia/Ho_Chi_Minh"
    purge_schedule = defs.resolve_schedule_def("news_purge_schedule")
    assert purge_schedule.cron_schedule == "0 3 * * *"
    fetch_job = defs.resolve_job_def("news_fetch")
    assert {key.to_user_string() for key in fetch_job.asset_layer.executable_asset_keys} == {
        "news_items"
    }
    purge_job = defs.resolve_job_def("news_purge")
    assert {key.to_user_string() for key in purge_job.asset_layer.executable_asset_keys} == {
        "news_retention"
    }


def test_volume_profiles_runs_in_nightly_eod_after_ohlcv_1d() -> None:
    profiles = next(asset for asset in EOD_ASSET_DEFS if asset.key == AssetKey("volume_profiles"))
    assert AssetKey("ohlcv_1d") in profiles.dependency_keys
    nightly = defs.resolve_job_def("nightly_eod")
    assert "volume_profiles" in {
        key.to_user_string() for key in nightly.asset_layer.executable_asset_keys
    }


def test_us_calendar_asset_schedule_and_definitions_load() -> None:
    repo = defs.get_repository_def()
    repo.load_all_definitions()
    schedule = defs.resolve_schedule_def("us_calendar_sync_schedule")
    assert schedule.cron_schedule == "0 1 1 * *"
    assert schedule.execution_timezone == "UTC"
    job = defs.resolve_job_def("us_calendar_sync")
    assert {key.to_user_string() for key in job.asset_layer.executable_asset_keys} == {
        "trading_calendar_us"
    }
    asset_keys = {asset.key.to_user_string() for asset in repo.asset_graph.asset_nodes}
    job_names = {job_def.name for job_def in repo.get_all_jobs()}
    assert "trading_calendar_us" in asset_keys
    assert asset_keys.isdisjoint(job_names)


def test_international_calendar_asset_schedule() -> None:
    schedule = defs.resolve_schedule_def("international_calendar_sync_schedule")
    assert schedule.cron_schedule == "10 1 1 * *"
    assert schedule.execution_timezone == "UTC"
    job = defs.resolve_job_def("international_calendar_sync")
    assert {key.to_user_string() for key in job.asset_layer.executable_asset_keys} == {
        "trading_calendar_international"
    }


@pytest.mark.db
def test_us_calendar_freshness_check_warns_when_under_90_days(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    from dagster import AssetCheckSeverity

    from gemtrade_data.jobs.calendar_markets import sync_us_calendar
    from gemtrade_data.orchestration.checks import us_calendar_freshness

    db_conn.commit()
    try:
        last_date = datetime.date(2026, 12, 31)
        sync_us_calendar(db_conn, start=datetime.date(2026, 11, 23), end=last_date)
        db_conn.commit()

        class ClockedGemtrade(FakeGemtrade):
            def __init__(self, as_of: datetime.date) -> None:
                super().__init__(RangedFakeSource({}), tmp_path)
                self._as_of = as_of

            def now(self) -> datetime.datetime:
                return datetime.datetime.combine(
                    self._as_of, datetime.time(1, 0), tzinfo=datetime.UTC
                )

        # 89 days before 2026-12-31 -> warns (< 90 days)
        warn_eval = us_calendar_freshness(ClockedGemtrade(datetime.date(2026, 10, 3)))
        assert warn_eval.passed is False
        assert warn_eval.severity == AssetCheckSeverity.WARN

        # 90 days before 2026-12-31 -> passes
        ok_eval = us_calendar_freshness(ClockedGemtrade(datetime.date(2026, 10, 2)))
        assert ok_eval.passed is True
    finally:
        db_conn.rollback()
        db_conn.execute("DELETE FROM trading_calendar WHERE market = 'us'")
        db_conn.commit()


def test_us_daily_asset_schedule_and_definitions_load() -> None:
    repo = defs.get_repository_def()
    repo.load_all_definitions()
    schedule = defs.resolve_schedule_def("us_daily_sync_schedule")
    assert schedule.cron_schedule == "30 0 * * *"
    assert schedule.execution_timezone == "UTC"
    job = defs.resolve_job_def("us_daily_sync")
    assert "us_ohlcv_1d" in {key.to_user_string() for key in job.asset_layer.executable_asset_keys}
    asset_keys = {asset.key.to_user_string() for asset in repo.asset_graph.asset_nodes}
    job_names = {job_def.name for job_def in repo.get_all_jobs()}
    schedule_names = {sched.name for sched in repo.schedule_defs}
    assert "us_ohlcv_1d" in asset_keys
    assert "us_daily_sync" in job_names
    assert "us_daily_sync_schedule" in schedule_names
    assert asset_keys.isdisjoint(job_names)


@pytest.mark.parametrize(
    ("job_name", "bars_asset", "apply_asset", "cron"),
    [
        ("eu_daily_sync", "eu_ohlcv_1d", "trading_eu_corporate_actions", "30 17 * * 1-5"),
        ("tse_daily_sync", "tse_ohlcv_1d", "trading_tse_corporate_actions", "30 7 * * 1-5"),
    ],
)
def test_eu_and_tse_daily_jobs_end_with_the_nav(
    job_name: str, bars_asset: str, apply_asset: str, cron: str
) -> None:
    """BR-194: each market's bars, then its corporate actions, then the NAV, after its close."""
    schedule = defs.resolve_schedule_def(f"{job_name}_schedule")
    assert schedule.cron_schedule == cron
    assert schedule.execution_timezone == "UTC"
    job = defs.resolve_job_def(job_name)
    assert {key.to_user_string() for key in job.asset_layer.executable_asset_keys} == {
        bars_asset,
        apply_asset,
        "international_portfolio_nav",
        job_name.replace("_daily_sync", "_season_standings"),
    }
    graph = defs.get_repository_def().asset_graph
    assert graph.get(AssetKey(apply_asset)).parent_keys == {AssetKey(bars_asset)}
    standings = AssetKey(job_name.replace("_daily_sync", "_season_standings"))
    assert graph.get(standings).parent_keys == {AssetKey(apply_asset)}


def test_international_nav_job_definitions_load_without_its_own_schedule() -> None:
    """I1: the NAV runs inside `us_daily_sync`; `international_nav_sync` stays for manual reruns."""
    repo = defs.get_repository_def()
    repo.load_all_definitions()
    job = defs.resolve_job_def("international_nav_sync")
    assert {key.to_user_string() for key in job.asset_layer.executable_asset_keys} == {
        "international_portfolio_nav"
    }
    asset_keys = {asset.key.to_user_string() for asset in repo.asset_graph.asset_nodes}
    job_names = {job_def.name for job_def in repo.get_all_jobs()}
    schedule_names = {sched.name for sched in repo.schedule_defs}
    assert "international_portfolio_nav" in asset_keys
    assert "international_nav_schedule" not in schedule_names
    assert asset_keys.isdisjoint(job_names)
    nightly = defs.resolve_job_def("nightly_eod")
    assert "international_portfolio_nav" not in {
        key.to_user_string() for key in nightly.asset_layer.executable_asset_keys
    }


def test_us_corporate_actions_sit_between_us_daily_bars_and_international_nav() -> None:
    """I1: the US apply depends on the Yahoo sync and the NAV depends on the apply, in one job."""
    repo = defs.get_repository_def()
    repo.load_all_definitions()
    graph = repo.asset_graph
    apply_key = AssetKey("trading_us_corporate_actions")
    assert graph.get(apply_key).parent_keys == {AssetKey("us_ohlcv_1d")}
    # S16: the EU and TSE chains also apply their actions before the NAV.
    assert graph.get(AssetKey("international_portfolio_nav")).parent_keys == {
        apply_key,
        AssetKey("trading_eu_corporate_actions"),
        AssetKey("trading_tse_corporate_actions"),
    }
    job = defs.resolve_job_def("us_daily_sync")
    assert {key.to_user_string() for key in job.asset_layer.executable_asset_keys} == {
        "us_ohlcv_1d",
        "trading_us_corporate_actions",
        "international_portfolio_nav",
        "us_season_standings",
    }
    preopen = defs.resolve_job_def("preopen_reference")
    preopen_keys = {key.to_user_string() for key in preopen.asset_layer.executable_asset_keys}
    assert "trading_corporate_actions" in preopen_keys
    assert "trading_us_corporate_actions" not in preopen_keys


US_NIGHT_RUN = datetime.datetime(2026, 11, 25, 0, 30, tzinfo=datetime.UTC)


def _materialize_us_night(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, jobs: "FakeTradingJobs"
) -> tuple[ExecuteInProcessResult, list[tuple[str, str]]]:
    from gemtrade_data.orchestration.assets import (
        international_portfolio_nav,
        trading_us_corporate_actions,
        us_ohlcv_1d,
    )

    events: list[tuple[str, str]] = []

    def fake_sync(conn: object, *, now: datetime.datetime, **kwargs: object) -> JobOutcome:
        del conn, kwargs
        events.append(("sync_us_daily", now.date().isoformat()))
        detail = {
            "symbols_ok": 1,
            "symbols_failed": [],
            "delayed_bars_written": 0,
            "delayed_status": "ok",
        }
        return JobOutcome(rows=1, status="success", detail=detail)

    def fake_nav(conn: object, nav_date: datetime.date) -> JobOutcome:
        del conn
        events.append(("international_nav", nav_date.isoformat()))
        return JobOutcome(rows=1, status="success", detail={"accounts": 1, "missingPrices": []})

    class RecordingJobs:
        def run(self, name: str, trading_date: datetime.date) -> InternalJobResult:
            events.append((name, trading_date.isoformat()))
            return jobs.run(name, trading_date)

    monkeypatch.setattr(assets_module, "sync_us_daily", fake_sync)
    monkeypatch.setattr(assets_module, "compute_international_nav", fake_nav)
    monkeypatch.setattr(
        assets_module,
        "run_recorded",
        lambda _conn, job, _partition, work: assets_module._raise_if_failed(job, work()),
    )
    gemtrade = FakeGemtrade(RangedFakeSource({}), tmp_path)
    gemtrade.connect = lambda: nullcontext(object())  # type: ignore[method-assign, assignment]
    gemtrade.now = lambda: US_NIGHT_RUN  # type: ignore[method-assign]
    gemtrade.trading_jobs = lambda: RecordingJobs()  # type: ignore[method-assign, assignment, return-value]
    result = materialize(
        [us_ohlcv_1d, trading_us_corporate_actions, international_portfolio_nav],
        resources={"gemtrade": gemtrade},
        raise_on_error=False,
    )
    return result, events


def test_us_night_applies_corporate_actions_for_the_us_session_before_the_nav(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """I1: 00:30 UTC on 25 Nov is the evening of the 24 Nov US session in New York."""
    result, events = _materialize_us_night(monkeypatch, tmp_path, FakeTradingJobs())

    assert result.success
    assert events == [
        ("sync_us_daily", "2026-11-25"),
        ("apply-us-corporate-actions", "2026-11-24"),
        ("international_nav", "2026-11-25"),
    ]


def test_us_night_skips_the_nav_when_the_us_corporate_actions_job_fails(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    jobs = FakeTradingJobs(fail_on="apply-us-corporate-actions")
    result, events = _materialize_us_night(monkeypatch, tmp_path, jobs)

    assert not result.success
    assert [name for name, _date in events] == ["sync_us_daily", "apply-us-corporate-actions"]


def test_us_ohlcv_1d_asset_invokes_sync_us_daily(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from gemtrade_data.orchestration.assets import us_ohlcv_1d

    captured: list[datetime.datetime] = []

    def fake_sync(
        conn: object, *, yahoo: object, now: datetime.datetime, **kwargs: object
    ) -> JobOutcome:
        del conn, yahoo, kwargs
        captured.append(now)
        return JobOutcome(
            rows=12,
            status="success",
            detail={
                "symbols_ok": 2,
                "symbols_failed": [],
                "delayed_bars_written": 0,
                "delayed_status": "skipped_no_alpaca",
            },
        )

    monkeypatch.setattr(assets_module, "sync_us_daily", fake_sync)
    monkeypatch.setattr(
        assets_module,
        "run_recorded",
        lambda _conn, _job, _partition, work: work(),
    )
    gemtrade = FakeGemtrade(RangedFakeSource({}), tmp_path)
    gemtrade.connect = lambda: nullcontext(object())  # type: ignore[method-assign, assignment]

    result = materialize([us_ohlcv_1d], resources={"gemtrade": gemtrade}, raise_on_error=False)

    assert result.success
    assert len(captured) == 1
    mat = result.asset_materializations_for_node("us_ohlcv_1d")[0]
    assert mat.metadata["rows"].value == 12
    assert mat.metadata["status"].value == "success"
    assert mat.metadata["symbols_ok"].value == 2


def test_account_purge_runs_daily_through_the_trading_jobs_endpoint() -> None:
    """BR-05: deleted accounts are purged every day, weekends and holidays included, so no
    account outlives the 7-day window by more than one day."""
    schedule = defs.resolve_schedule_def("account_purge_schedule")
    assert schedule.cron_schedule == "30 3 * * *"
    assert schedule.execution_timezone == "Asia/Ho_Chi_Minh"
    job = defs.resolve_job_def("account_purge")
    assert {key.to_user_string() for key in job.asset_layer.executable_asset_keys} == {
        "deleted_users_purge"
    }
    nightly = defs.resolve_job_def("nightly_eod")
    assert "deleted_users_purge" not in {
        key.to_user_string() for key in nightly.asset_layer.executable_asset_keys
    }


@pytest.mark.db
def test_deleted_users_purge_asset_calls_the_purge_job(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    db_conn.commit()
    jobs = FakeTradingJobs()
    gemtrade = FakeGemtrade(RangedFakeSource({}), tmp_path)
    gemtrade.trading_jobs = lambda: jobs  # type: ignore[attr-defined]
    result = materialize(ACCOUNT_ASSETS, resources={"gemtrade": gemtrade}, raise_on_error=False)
    assert result.success
    assert jobs.calls == [("purge-deleted-users", RUN_TIME.date())]
    recorded = {row[0] for row in db_conn.execute("SELECT job FROM job_runs").fetchall()}
    assert "trading_purge_deleted_users" in recorded


def test_one_failing_market_does_not_keep_the_others_from_being_ranked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BR-199: LSE fails, XETRA and Paris are still ranked, and the asset reports LSE."""
    ranked: list[str] = []

    def fake_run(_conn: object, *, market: str, now: object, record: object) -> JobOutcome:
        if market == "lse":
            raise ValueError("no LSE session")
        ranked.append(market)
        return JobOutcome(rows=1, status="success", detail={})

    monkeypatch.setattr(assets_module, "run_market_seasons", fake_run)
    gemtrade = MagicMock()
    gemtrade.now.return_value = RUN_TIME

    with pytest.raises(Failure, match="lse: no LSE session"):
        assets_module._snapshot_market_seasons(MagicMock(), gemtrade, ("xetra", "lse", "paris"))
    assert ranked == ["xetra", "paris"]

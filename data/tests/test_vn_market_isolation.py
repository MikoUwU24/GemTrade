"""RF1 isolation tests: VN data jobs, realtime loaders, and dbt models ignore non-VN symbols."""

from __future__ import annotations

import argparse
import datetime
import json
import os
import uuid
from collections.abc import Iterator, Mapping, Sequence
from contextlib import nullcontext
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

import psycopg
import pyarrow.parquet as pq
import pytest
import test_season_standings as season
from conftest import (
    DEFAULT_TEST_DATABASE_URL,
    SAFE_DATABASE_NAME,
    TRUNCATE_SQL,
    US_TEST_SYMBOL,
    RangedFakeSource,
    seed_us_symbol,
)
from psycopg.conninfo import conninfo_to_dict

from gemtrade_data import cli
from gemtrade_data.adapters.corporate_events import CorporateEventSource
from gemtrade_data.adapters.dnse_catalog import CatalogEntry, DerivativesCatalogSource
from gemtrade_data.adapters.vietcap_financials import (
    VN_TZ,
    FinancialItem,
    FinancialsSource,
    RawPeriod,
    RawProfile,
    RawShareholder,
    RawStatements,
    Section,
    StatementKind,
)
from gemtrade_data.alerts.store import PgAlertStore
from gemtrade_data.bronze import BronzeWriter
from gemtrade_data.config import Settings
from gemtrade_data.contracts import ForeignFlow
from gemtrade_data.db.repo import (
    list_instruments,
    load_daily_series,
    load_trading_days,
    replace_calendar,
    upsert_daily_bars,
    upsert_instruments,
)
from gemtrade_data.domain import DailyBar, Exchange, InstrumentInfo
from gemtrade_data.international.market_seed import seed_market_universe
from gemtrade_data.jobs.alerts_daily import evaluate_daily_alerts, run_alert_housekeeping
from gemtrade_data.jobs.calendar import build_calendar
from gemtrade_data.jobs.corporate_actions import EXPECTED_HEADERS, Observation
from gemtrade_data.jobs.corporate_actions_postcheck import postcheck_corporate_actions
from gemtrade_data.jobs.corporate_actions_sync import sync_corporate_actions
from gemtrade_data.jobs.derivatives_catalog import seed_derivatives, seed_groups
from gemtrade_data.jobs.entrypoints import (
    QualityCounts,
    check_ohlcv_quality,
    compute_indicators,
    indicator_row_gap,
    refresh_market,
)
from gemtrade_data.jobs.financials_sync import SyncOptions, sync_financials
from gemtrade_data.jobs.foreign_flows import backfill_foreign_flows, sync_foreign_flows
from gemtrade_data.jobs.futures_daily_bars import build_futures_daily_bars
from gemtrade_data.jobs.gold_parquet import export_gold_parquet
from gemtrade_data.jobs.indicators_daily import compute_indicators_daily
from gemtrade_data.jobs.ingest_daily import ingest_daily
from gemtrade_data.jobs.portfolio_nav import compute_portfolio_nav
from gemtrade_data.jobs.screener_build import build_screener
from gemtrade_data.jobs.seed_reference import seed_reference
from gemtrade_data.jobs.volume_profile import VOLUME_PROFILE_SESSIONS, compute_volume_profiles
from gemtrade_data.marketdata.clock import VIETNAM_TZ
from gemtrade_data.news.store import load_tag_vocabulary
from gemtrade_data.realtime.dnse_foreign import map_foreign_row
from gemtrade_data.realtime.reference_prices import (
    load_instruments,
    load_reference_prices,
    load_seeded_limits,
)
from gemtrade_data.realtime.session_hours import (
    CachedTradingCalendar,
    hose_policy,
    in_session,
    load_trading_day,
)
from gemtrade_data.realtime.universe import EXCHANGES, load_universe
from gemtrade_data.screener.dbt_runner import run_dbt

pytestmark = pytest.mark.db

VN_DATE = datetime.date(2030, 4, 30)
VN_DATE_NEXT = datetime.date(2030, 5, 2)
RUN_TIME = datetime.datetime(2030, 4, 30, 16, 0, tzinfo=VIETNAM_TZ)
EXPIRES_FUTURE = datetime.datetime(2030, 12, 31, 17, 0, tzinfo=VIETNAM_TZ)
FOREIGN_FIXTURE = Path(__file__).parent / "fixtures" / "dnse" / "foreign_trading_fpt.json"
FOREIGN_ROW = json.loads(FOREIGN_FIXTURE.read_text(encoding="utf-8"))["foreigners"][0]


@pytest.fixture(autouse=True)
def _clean_committed_inputs(db_conn: psycopg.Connection) -> Iterator[None]:
    # Several jobs commit their inputs. db_conn has already verified the database name.
    try:
        yield
    finally:
        db_conn.rollback()
        db_conn.execute(TRUNCATE_SQL)
        db_conn.commit()


def _test_db_url() -> str:
    """The URL handed to the CLI and dbt, which DROP/TRUNCATE outside the guarded `db_conn`."""
    url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    database_name = conninfo_to_dict(url).get("dbname")
    if database_name != SAFE_DATABASE_NAME:
        pytest.fail(
            f"refusing to run against database {database_name!r}; expected {SAFE_DATABASE_NAME!r}"
        )
    return url


def _settings(tmp_path: Path) -> Settings:
    return Settings.from_env(
        {
            "DATABASE_URL": _test_db_url(),
            "BRONZE_URI": f"file://{tmp_path / 'bronze'}",
            "GOLD_URI": f"file://{tmp_path / 'gold'}",
            "SOURCE_DELAY_SEC": "0",
        }
    )


def _seed_vn_stock(
    conn: psycopg.Connection, symbol: str = "FPT", exchange: Exchange = "HOSE"
) -> None:
    upsert_instruments(
        conn,
        [InstrumentInfo(symbol, exchange, f"{symbol} Corp", "stock", 0)],
    )


def _create_user(conn: psycopg.Connection) -> str:
    user_id = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO users"
        " (id, email, password_hash, nickname, terms_accepted_at, email_verified_at)"
        " VALUES (%s, %s, 'hash', %s, %s, %s)",
        (user_id, f"rf1-{user_id}@example.com", f"rf1-{user_id[:8]}", RUN_TIME, RUN_TIME),
    )
    return user_id


def test_repo_list_instruments_and_daily_series_ignore_us(db_conn: psycopg.Connection) -> None:
    _seed_vn_stock(db_conn, "FPT")
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    upsert_daily_bars(
        db_conn,
        [
            DailyBar("FPT", VN_DATE, 45000, 46000, 44500, 45500, 1000, "test"),
            DailyBar(us_sym, VN_DATE, 18000, 18500, 17900, 18200, 500, "test"),
        ],
    )

    listed = [inst.symbol for inst in list_instruments(db_conn)]
    assert listed == ["FPT"]
    assert us_sym not in listed

    with pytest.raises(ValueError, match=us_sym):
        load_daily_series(db_conn, us_sym)


def test_repo_and_build_calendar_use_vn_partition_and_preserve_us(
    db_conn: psycopg.Connection,
) -> None:
    _seed_vn_stock(db_conn, "VNINDEX", "INDEX")
    _seed_vn_stock(db_conn, "FPT", "HOSE")
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    assert us_sym == US_TEST_SYMBOL

    replace_calendar(db_conn, VN_DATE, VN_DATE, set(), "vn_holiday")
    assert load_trading_days(db_conn, VN_DATE, VN_DATE) == set()

    us_row = db_conn.execute(
        "SELECT is_trading_day FROM trading_calendar WHERE market = 'us' AND date = %s",
        (VN_DATE,),
    ).fetchone()
    assert us_row == (True,)

    # FakeSource returns a bar on VN_DATE_NEXT for VNINDEX only; calendar upserts market='vn'.
    source = RangedFakeSource(
        {
            "VNINDEX": [
                {
                    "date": VN_DATE_NEXT.isoformat(),
                    "open": 120000,
                    "high": 121000,
                    "low": 119000,
                    "close": 120500,
                    "volume": 100,
                }
            ]
        }
    )
    outcome = build_calendar(
        db_conn,
        source,
        start=VN_DATE,
        end=VN_DATE_NEXT,
        index_symbols=("VNINDEX",),
        stock_symbols=("FPT",),
    )
    assert outcome.status == "success"
    assert load_trading_days(db_conn, VN_DATE, VN_DATE_NEXT) == {VN_DATE_NEXT}
    assert all(sym != US_TEST_SYMBOL for sym, _, _ in source.fetch_calls)
    us_still_open = db_conn.execute(
        "SELECT is_trading_day FROM trading_calendar WHERE market = 'us' AND date = %s",
        (VN_DATE,),
    ).fetchone()
    assert us_still_open == (True,)


def test_ingest_and_refresh_daily_never_fetch_us_symbol(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_vn_stock(db_conn, "FPT")
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    db_conn.commit()
    bar_record = {
        "date": VN_DATE.isoformat(),
        "open": 45000,
        "high": 46000,
        "low": 44500,
        "close": 45500,
        "volume": 1000,
    }
    source = RangedFakeSource(
        {"FPT": [bar_record], us_sym: [bar_record]},
        instruments=[InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)],
    )
    settings = _settings(tmp_path)

    refresh_outcome = refresh_market(
        db_conn, source, settings, run_id="rf1-refresh", now=lambda: RUN_TIME
    )
    assert refresh_outcome.status == "success"
    assert refresh_outcome.rows == 1
    assert [sym for sym, _, _ in source.fetch_calls] == ["FPT"]

    ingest_source = RangedFakeSource({"FPT": [bar_record], us_sym: [bar_record]})
    vn_only = list_instruments(db_conn)
    ingest_report = ingest_daily(
        db_conn,
        ingest_source,
        BronzeWriter(settings.bronze_uri, settings.storage_options()),
        vn_only,
        VN_DATE,
        VN_DATE,
        run_id="rf1-ingest",
        today=lambda: VN_DATE,
    )
    assert ingest_report.symbols_ok == 1
    assert [sym for sym, _, _ in ingest_source.fetch_calls] == ["FPT"]
    us_bars = db_conn.execute(
        "SELECT count(*) FROM ohlcv_1d WHERE symbol = %s", (us_sym,)
    ).fetchone()
    assert us_bars == (0,)


def test_compute_indicators_daily_and_checks_ignore_us(db_conn: psycopg.Connection) -> None:
    _seed_vn_stock(db_conn, "FPT")
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    replace_calendar(db_conn, VN_DATE, VN_DATE, {VN_DATE}, "test")
    # Even if a US trading day is marked closed while VN is open, VN quality checks ignore it.
    db_conn.execute(
        "UPDATE trading_calendar SET is_trading_day = false WHERE market = 'us' AND date = %s",
        (VN_DATE,),
    )
    days = [VN_DATE - datetime.timedelta(days=offset) for offset in range(25)]
    upsert_daily_bars(
        db_conn,
        [DailyBar("FPT", day, 45000, 46000, 44500, 45500, 1000, "test") for day in days]
        + [DailyBar(us_sym, VN_DATE, 18000, 18500, 17900, 18200, 500, "test")],
    )

    report = compute_indicators_daily(db_conn, None)
    assert report.symbols_done == 1
    assert db_conn.execute(
        "SELECT count(*) FROM indicators_daily WHERE symbol = %s", (us_sym,)
    ).fetchone() == (0,)
    assert check_ohlcv_quality(db_conn) == QualityCounts(0, 0, 0, 0)
    assert indicator_row_gap(db_conn) == 0

    with pytest.raises(ValueError, match=us_sym):
        compute_indicators(db_conn, symbols=[us_sym])


def test_derivatives_catalog_and_groups_ignore_us(db_conn: psycopg.Connection) -> None:
    vn30_syms = [f"S{i:02d}" for i in range(30)]
    upsert_instruments(
        db_conn,
        [
            InstrumentInfo("VN30", "INDEX", "VN30", "index", 2),
            *(InstrumentInfo(sym, "HOSE", sym, "stock", 0) for sym in vn30_syms),
        ],
    )
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    # Seed a US warrant row too; VN delist/expiry/group sync must leave it untouched.
    db_conn.execute(
        """
        INSERT INTO instruments
          (symbol, exchange, name, kind, price_scale, status, market, currency)
        VALUES ('USCW.US', 'NASDAQ', 'US Warrant', 'cw', 2, 'listed', 'us', 'USD')
        """
    )

    class FakeCatalog(DerivativesCatalogSource):
        def covered_warrants(self) -> list[CatalogEntry]:
            return [CatalogEntry("CS002601", "HOSE", "CW S00")]

        def vn30_futures(self) -> list[CatalogEntry]:
            return [CatalogEntry("41I1FA000", "HNX", "VN30F")]

        def vn30_constituents(self) -> list[str]:
            return vn30_syms

    outcome = seed_derivatives(db_conn, FakeCatalog(), today=VN_DATE)
    assert outcome.status == "success"
    db_conn.execute(
        "INSERT INTO instrument_groups(code,symbol) VALUES ('VN30', %s), ('CW:USA', %s)",
        (us_sym, us_sym),
    )
    groups_outcome = seed_groups(db_conn, FakeCatalog())
    assert groups_outcome.status == "success"
    assert groups_outcome.detail["cw_groups"] == 0

    assert db_conn.execute(
        "SELECT status FROM instruments WHERE symbol = 'USCW.US'"
    ).fetchone() == ("listed",)
    assert db_conn.execute(
        "SELECT code FROM instrument_groups WHERE symbol = %s ORDER BY code", (us_sym,)
    ).fetchall() == [("CW:USA",), ("VN30",)]


def test_seed_reference_never_asks_secdef_for_us_symbol(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    del tmp_path
    _seed_vn_stock(db_conn, "FPT")
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    db_conn.commit()

    class FakeSecdefs:
        def __init__(self) -> None:
            self.calls: list[str] = []

        def fetch(self, symbol: str) -> Mapping[str, object] | None:
            self.calls.append(symbol)
            return {
                "symbol": symbol,
                "basicPrice": 46.85,
                "ceilingPrice": 50.1,
                "floorPrice": 43.6,
            }

    secdefs = FakeSecdefs()
    outcome = seed_reference(db_conn, secdefs, trading_date=VN_DATE)
    assert outcome.status == "success"
    assert secdefs.calls == ["FPT"]
    assert db_conn.execute(
        "SELECT count(*) FROM reference_prices WHERE symbol = %s", (us_sym,)
    ).fetchone() == (0,)


def test_futures_daily_bars_ignores_us_calendar_and_us_instruments(
    db_conn: psycopg.Connection,
) -> None:
    upsert_instruments(db_conn, [InstrumentInfo("41I1FA000", "HNX", "VN30F", "future", 1)])
    seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    # Seed a US future row with 1m bars and mark VN closed while US is open.
    db_conn.execute(
        """
        INSERT INTO instruments
          (symbol, exchange, name, kind, price_scale, status, market, currency)
        VALUES ('ES.US', 'NASDAQ', 'US Future', 'future', 2, 'listed', 'us', 'USD')
        """
    )
    replace_calendar(db_conn, VN_DATE, VN_DATE, set(), "test")
    bar_ts = datetime.datetime.combine(VN_DATE, datetime.time(9, 15), tzinfo=VIETNAM_TZ)
    db_conn.execute(
        "INSERT INTO ohlcv_1m (symbol, ts, open, high, low, close, volume) VALUES "
        "('41I1FA000', %s, 13000, 13050, 12950, 13020, 100), "
        "('ES.US', %s, 500000, 500500, 499500, 500100, 200)",
        (bar_ts, bar_ts),
    )

    holiday_report = build_futures_daily_bars(db_conn, trading_date=VN_DATE)
    assert holiday_report.rows == 0
    assert db_conn.execute("SELECT count(*) FROM ohlcv_1d").fetchone() == (0,)

    replace_calendar(db_conn, VN_DATE, VN_DATE, {VN_DATE}, "test")
    open_report = build_futures_daily_bars(db_conn, trading_date=VN_DATE)
    assert open_report.rows == 1
    assert open_report.contracts == 1
    rows = db_conn.execute("SELECT symbol FROM ohlcv_1d ORDER BY symbol").fetchall()
    assert rows == [("41I1FA000",)]


def test_corporate_actions_sync_never_requests_or_writes_us(
    db_conn: psycopg.Connection,
) -> None:
    _seed_vn_stock(db_conn, "FPT")
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    asked_symbols: list[str] = []

    class FakeCaSource(CorporateEventSource):
        name = "dnse"
        last_skipped = 0

        def fetch(self, symbols: Sequence[str], since: datetime.date) -> list[Observation]:
            del since
            asked_symbols.extend(symbols)
            return [
                Observation(
                    source="dnse",
                    symbol="FPT",
                    kind="cash_dividend",
                    ex_date=VN_DATE_NEXT,
                    record_date=VN_DATE_NEXT + datetime.timedelta(days=1),
                    payment_date=VN_DATE_NEXT + datetime.timedelta(days=10),
                    cash_per_share=1000,
                    ratio_numerator=None,
                    ratio_denominator=None,
                    raw={"symbol": "FPT", "cash": 1000},
                )
            ]

    outcome = sync_corporate_actions(db_conn, [FakeCaSource()], today=VN_DATE)
    assert outcome.status == "success"
    assert asked_symbols == ["FPT"]
    assert us_sym not in asked_symbols
    assert db_conn.execute(
        "SELECT count(*) FROM corporate_actions WHERE symbol = %s", (us_sym,)
    ).fetchone() == (0,)


def test_corporate_actions_postcheck_ignores_us_actions_and_us_calendar(
    db_conn: psycopg.Connection,
) -> None:
    _seed_vn_stock(db_conn, "FPT")
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    # VN calendar: VN_DATE is trading day; next two days are VN holidays, but US is open.
    d1 = VN_DATE + datetime.timedelta(days=1)
    d2 = VN_DATE + datetime.timedelta(days=2)
    replace_calendar(db_conn, VN_DATE, d2, {VN_DATE}, "test")
    for day in (d1, d2):
        seed_us_symbol(db_conn, trading_date=day, is_trading_day=True)

    db_conn.execute(
        """
        INSERT INTO corporate_actions (
            symbol, kind, ex_date, record_date, payment_date,
            cash_per_share, status, source
        )
        VALUES
          ('FPT', 'cash_dividend', %s, %s, %s, 1000, 'confirmed', 'dnse'),
          (%s, 'cash_dividend', %s, %s, %s, 25, 'manual', 'manual')
        """,
        (VN_DATE, VN_DATE, d2, us_sym, VN_DATE, VN_DATE, d2),
    )

    outcome = postcheck_corporate_actions(db_conn, today=d2)
    # FPT has 0 VN sessions after ex_date (so no missing_adjustment), and AAPL.US is ignored.
    assert outcome.status == "success"
    assert outcome.rows == 1
    assert outcome.detail["alerts"] == []


def test_financials_sync_never_fetches_or_writes_us(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_vn_stock(db_conn, "FPT")
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    db_conn.commit()
    requested: list[str] = []

    class FakeFinancials(FinancialsSource):
        shareholders_skipped = 0

        def metrics(self) -> list[FinancialItem]:
            return [
                FinancialItem("income_statement", "isa3", "Doanh thu", "Revenue", 1, None, "ISA3")
            ]

        def statements(self, symbol: str, section: Section) -> RawStatements:
            requested.append(symbol)
            statement_map: dict[Section, StatementKind] = {
                "INCOME_STATEMENT": "income_statement",
                "BALANCE_SHEET": "balance_sheet",
                "CASH_FLOW": "cash_flow",
            }
            statement = statement_map[section]
            period = RawPeriod(
                period_type="quarter",
                fiscal_year=2030,
                fiscal_quarter=1,
                public_date=VN_DATE,
                source_updated_at=RUN_TIME,
                values={"isa3": Decimal("1000")} if section == "INCOME_STATEMENT" else {},
            )
            return RawStatements(
                symbol=symbol,
                section=section,
                statement=statement,
                years=[],
                quarters=[period],
                raw_body="{}",
            )

        def profile(self, symbol: str) -> RawProfile:
            requested.append(symbol)
            return RawProfile(
                symbol=symbol,
                issue_shares=1_000_000,
                shares_mkt_cap=1_000_000,
                name_vi=symbol,
                name_en=symbol,
                com_type_code="CTCP",
                sector="Tech",
                sector_vn="Cong nghe",
                icb_code_lv2="9500",
                icb_code_lv4="9530",
                raw_body="{}",
            )

        def shareholders(self, symbol: str) -> list[RawShareholder]:
            requested.append(symbol)
            return []

    settings = _settings(tmp_path)
    bronze = BronzeWriter(settings.bronze_uri, settings.storage_options())
    outcome = sync_financials(
        db_conn,
        FakeFinancials(),
        bronze,
        SyncOptions(
            max_symbols=10,
            now=lambda: datetime.datetime(2030, 4, 30, 19, 0, tzinfo=VN_TZ),
        ),
    )
    assert outcome.status == "success"
    assert set(requested) == {"FPT"}
    assert us_sym not in requested
    assert db_conn.execute(
        "SELECT count(*) FROM financial_fetch_state WHERE symbol = %s", (us_sym,)
    ).fetchone() == (0,)

    # Explicit symbol list targeting AAPL.US is also ignored without hitting source.
    requested.clear()
    explicit = sync_financials(
        db_conn,
        FakeFinancials(),
        bronze,
        SyncOptions(
            symbols=[us_sym],
            now=lambda: datetime.datetime(2030, 4, 30, 19, 5, tzinfo=VN_TZ),
        ),
    )
    assert explicit.rows == 0
    assert requested == []


def test_foreign_flows_sync_and_backfill_ignore_us_symbol_and_us_calendar(
    db_conn: psycopg.Connection,
) -> None:
    _seed_vn_stock(db_conn, "FPT")
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    seed_us_symbol(db_conn, trading_date=VN_DATE_NEXT, is_trading_day=True)
    replace_calendar(db_conn, VN_DATE, VN_DATE_NEXT, {VN_DATE_NEXT}, "test")
    db_conn.commit()

    asked: list[tuple[str, datetime.date]] = []

    def fake_fetch(symbol: str, day: datetime.date) -> ForeignFlow:
        asked.append((symbol, day))
        return map_foreign_row(
            {**FOREIGN_ROW, "symbol": symbol, "time": f"{day}T15:33:09.657+07:00"}
        )

    # On VN_DATE, VN calendar is closed even though US calendar is open -> skip without fetching.
    skipped = sync_foreign_flows(db_conn, fetch=fake_fetch, day=VN_DATE)
    assert skipped.detail == {"skipped": "not_trading_day"}
    assert asked == []

    # Backfill over [VN_DATE, VN_DATE_NEXT] fetches only FPT on VN_DATE_NEXT.
    outcome = backfill_foreign_flows(db_conn, fetch=fake_fetch, start=VN_DATE, end=VN_DATE_NEXT)
    assert outcome.status == "success"
    assert outcome.rows == 1
    assert asked == [("FPT", VN_DATE_NEXT)]
    assert db_conn.execute(
        "SELECT count(*) FROM foreign_flows_daily WHERE symbol = %s", (us_sym,)
    ).fetchone() == (0,)


def test_alerts_daily_and_housekeeping_ignore_us_instruments(
    db_conn: psycopg.Connection,
) -> None:
    user_id = _create_user(db_conn)
    try:
        _seed_vn_stock(db_conn, "FPT")
        _seed_vn_stock(db_conn, "VNOLD")
        db_conn.execute("UPDATE instruments SET status = 'delisted' WHERE symbol = 'VNOLD'")
        us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
        db_conn.execute(
            """
            INSERT INTO instruments
              (symbol, exchange, name, kind, price_scale, status, market, currency)
            VALUES ('USOLD.US', 'NASDAQ', 'Old US', 'stock', 2, 'delisted', 'us', 'USD')
            """
        )
        upsert_daily_bars(
            db_conn,
            [
                DailyBar("FPT", VN_DATE, 45000, 46000, 44500, 46000, 1000, "test"),
                DailyBar(us_sym, VN_DATE, 18000, 19000, 17900, 19000, 1000, "test"),
            ],
        )

        cond = json.dumps(
            {
                "all": [
                    {
                        "left": {"kind": "price"},
                        "op": ">=",
                        "right": {"kind": "const", "value": 100},
                    }
                ]
            }
        )
        vn_alert = str(uuid.uuid4())
        us_alert = str(uuid.uuid4())
        vn_delisted_alert = str(uuid.uuid4())
        us_delisted_alert = str(uuid.uuid4())
        us_expired_alert = str(uuid.uuid4())
        for aid, sym, tf, expires in (
            (vn_alert, "FPT", "1D", EXPIRES_FUTURE),
            (us_alert, us_sym, "1D", EXPIRES_FUTURE),
            (vn_delisted_alert, "VNOLD", "1m", EXPIRES_FUTURE),
            (us_delisted_alert, "USOLD.US", "1m", EXPIRES_FUTURE),
            (us_expired_alert, us_sym, "1m", RUN_TIME - datetime.timedelta(minutes=5)),
        ):
            db_conn.execute(
                """
                INSERT INTO alerts (
                    id, user_id, symbol, timeframe, condition, mode,
                    cooldown_sec, tick_price, status, expires_at, created_at, updated_at
                )
                VALUES (%s, %s, %s, %s, %s::jsonb, 'every_bar', 300, false, 'active', %s, %s, %s)
                """,
                (aid, user_id, sym, tf, cond, expires, RUN_TIME, RUN_TIME),
            )
        db_conn.commit()

        report = evaluate_daily_alerts(
            db_conn, trading_date=VN_DATE, now=RUN_TIME, store=PgAlertStore(lambda: db_conn)
        )
        assert report.alerts == 1
        assert report.fired == 1
        assert db_conn.execute(
            "SELECT count(*) FROM alert_events WHERE alert_id = %s", (us_alert,)
        ).fetchone() == (0,)

        hk = run_alert_housekeeping(db_conn, now=RUN_TIME, publish=lambda _id, _op: None)
        assert hk.expired == 0
        assert hk.inactive == 1
        statuses = dict(
            db_conn.execute(
                "SELECT id::text, status FROM alerts WHERE user_id = %s", (user_id,)
            ).fetchall()
        )
        assert statuses[vn_delisted_alert] == "instrument_inactive"
        assert statuses[us_delisted_alert] == "active"
        assert statuses[us_expired_alert] == "active"
    finally:
        db_conn.rollback()
        db_conn.execute("DELETE FROM users WHERE id = %s", (user_id,))
        db_conn.commit()


def test_portfolio_nav_ignores_us_positions_and_international_accounts(
    db_conn: psycopg.Connection,
) -> None:
    user_id = _create_user(db_conn)
    try:
        _seed_vn_stock(db_conn, "FPT")
        us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
        upsert_daily_bars(
            db_conn,
            [DailyBar("FPT", VN_DATE, 45000, 46000, 44500, 45000, 1000, "test")],
        )
        vn_acct = str(uuid.uuid4())
        intl_acct = str(uuid.uuid4())
        db_conn.execute(
            """
            INSERT INTO paper_accounts
              (id, user_id, kind, purpose, period_no, initial_cash, status, created_at)
            VALUES
              (%s, %s, 'base', 'personal', 1, 10000000, 'active', %s),
              (%s, %s, 'international', 'personal', 1, 10000000, 'active', %s)
            """,
            (vn_acct, user_id, RUN_TIME, intl_acct, user_id, RUN_TIME),
        )
        db_conn.execute(
            "INSERT INTO cash_balances (account_id, available, held) VALUES (%s, 5000000, 0)",
            (vn_acct,),
        )
        db_conn.execute(
            """
            INSERT INTO positions
              (account_id, symbol, qty_available, qty_held, qty_pending, avg_cost)
            VALUES
              (%s, 'FPT', 100, 0, 0, 40000),
              (%s, %s, 10, 0, 0, 18000)
            """,
            (vn_acct, vn_acct, us_sym),
        )

        db_conn.execute(
            """INSERT INTO portfolio_nav_daily
                 (account_id, date, currency, cash, market_value, nav, net_flow, twr_index)
               VALUES (%s, %s, 'USD', 10000000, 0, 10000000, 10000000, 1)""",
            (intl_acct, VN_DATE_NEXT),
        )
        # AAPL.US has NO bar in ohlcv_1d; if portfolio_nav read US positions it would skip vn_acct!
        outcome = compute_portfolio_nav(db_conn, VN_DATE)
        assert outcome.status == "success"
        assert outcome.rows == 1
        assert outcome.detail == {"accounts": 1, "missingPrices": []}
        nav_row = db_conn.execute(
            "SELECT market_value, nav FROM portfolio_nav_daily WHERE account_id = %s AND date = %s",
            (vn_acct, VN_DATE),
        ).fetchone()
        assert nav_row == (Decimal("4500000"), Decimal("9500000"))
        assert db_conn.execute(
            "SELECT date, currency FROM portfolio_nav_daily WHERE account_id = %s", (intl_acct,)
        ).fetchall() == [(VN_DATE_NEXT, "USD")]
    finally:
        db_conn.rollback()
        db_conn.execute("DELETE FROM users WHERE id = %s", (user_id,))
        db_conn.commit()


def test_volume_profile_ignores_us_bars_and_sessions(db_conn: psycopg.Connection) -> None:
    _seed_vn_stock(db_conn, "FPT")
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)

    db_conn.execute(
        """INSERT INTO volume_profiles
               (symbol, minute_of_session, avg_cum_volume, sessions, computed_for)
           VALUES (%s, 0, 790, 20, %s)""",
        (us_sym, VN_DATE),
    )
    assert compute_volume_profiles(db_conn, VN_DATE).rows == 0
    assert db_conn.execute(
        "SELECT avg_cum_volume FROM volume_profiles WHERE symbol = %s", (us_sym,)
    ).fetchall() == [(790,)]

    # 20 VN weekdays ending 2030-04-30, plus an extra US-only bar on a later day.
    days: list[datetime.date] = []
    cursor = datetime.date(2030, 3, 1)
    while len(days) < VOLUME_PROFILE_SESSIONS:
        if cursor.weekday() < 5:
            days.append(cursor)
        cursor += datetime.timedelta(days=1)

    for day in days:
        ts = datetime.datetime(day.year, day.month, day.day, 9, 0, tzinfo=VIETNAM_TZ)
        db_conn.execute(
            "INSERT INTO ohlcv_1m (symbol, ts, open, high, low, close, volume) VALUES "
            "('FPT', %s, 100, 100, 100, 100, 1000), "
            "(%s, %s, 200, 200, 200, 200, 500)",
            (ts, us_sym, ts),
        )

    run_date = days[-1] + datetime.timedelta(days=1)
    extra_ts = datetime.datetime(
        run_date.year, run_date.month, run_date.day, 9, 0, tzinfo=VIETNAM_TZ
    )
    db_conn.execute(
        "INSERT INTO ohlcv_1m (symbol, ts, open, high, low, close, volume)"
        " VALUES (%s, %s, 200, 200, 200, 200, 500)",
        (us_sym, extra_ts),
    )

    outcome = compute_volume_profiles(db_conn, run_date)
    assert outcome.detail["symbols"] == 1
    assert db_conn.execute(
        "SELECT avg_cum_volume FROM volume_profiles WHERE symbol = %s", (us_sym,)
    ).fetchall() == [(790,)]
    assert db_conn.execute(
        "SELECT avg_cum_volume FROM volume_profiles WHERE symbol = 'FPT' AND minute_of_session = 0"
    ).fetchone() == (1000,)


def test_export_gold_parquet_ignores_us_instruments_and_bars(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_vn_stock(db_conn, "FPT")
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)
    upsert_daily_bars(
        db_conn,
        [
            DailyBar("FPT", datetime.date(2030, 4, 30), 45000, 46000, 44500, 45500, 1000, "test"),
            DailyBar(us_sym, datetime.date(2031, 4, 30), 18000, 18500, 17900, 18200, 500, "test"),
        ],
    )
    settings = _settings(tmp_path)
    outcome = export_gold_parquet(db_conn, settings)
    assert outcome.rows == 1
    assert outcome.detail == {"years": 1, "rows": 1, "files": 2}
    gold_dir = tmp_path / "gold"
    assert (gold_dir / "ohlcv_1d" / "year=2030" / "part.parquet").is_file()
    assert not (gold_dir / "ohlcv_1d" / "year=2031" / "part.parquet").exists()
    inst_table = pq.read_table(gold_dir / "instruments.parquet").to_pylist()
    assert [row["symbol"] for row in inst_table] == ["FPT"]


def test_news_tag_vocabulary_ignores_us_stocks(db_conn: psycopg.Connection) -> None:
    _seed_vn_stock(db_conn, "FPT")
    db_conn.execute(
        """
        INSERT INTO instruments
          (symbol, exchange, name, kind, price_scale, status, market, currency)
        VALUES ('IBM', 'NASDAQ', 'IBM', 'stock', 2, 'listed', 'us', 'USD')
        """
    )
    vocab = load_tag_vocabulary(db_conn)
    assert "FPT" in vocab.known
    assert "IBM" not in vocab.known


def test_realtime_universe_and_reference_prices_ignore_us(db_conn: psycopg.Connection) -> None:
    upsert_instruments(
        db_conn,
        [
            InstrumentInfo("VNINDEX", "INDEX", "VN-Index", "index", 2),
            InstrumentInfo("41I1GC000", "HNX", "VN30F1M", "future", 1),
            InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0),
        ],
    )
    us_sym = seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)

    symbols = load_universe(db_conn, EXCHANGES)
    assert symbols == ["VNINDEX", "41I1GC000", "FPT"]
    assert us_sym not in symbols

    metas = load_instruments(db_conn)
    assert set(metas) == {"VNINDEX", "41I1GC000", "FPT"}
    assert us_sym not in metas


def test_realtime_session_hours_ignores_us_trading_calendar(db_conn: psycopg.Connection) -> None:
    replace_calendar(db_conn, VN_DATE, VN_DATE, set(), "test")
    seed_us_symbol(db_conn, trading_date=VN_DATE, is_trading_day=True)

    seed_us_symbol(db_conn, trading_date=VN_DATE_NEXT)
    assert load_trading_day(db_conn, VN_DATE_NEXT) is None
    assert load_trading_day(db_conn, VN_DATE) is False
    calendar = CachedTradingCalendar(lambda day: load_trading_day(db_conn, day))
    policy = hose_policy(calendar)
    vn_morning = datetime.datetime(2030, 4, 30, 10, 0, tzinfo=VIETNAM_TZ).astimezone(datetime.UTC)
    assert policy(vn_morning) is False
    assert in_session(vn_morning, calendar) is False


def test_dbt_models_and_build_screener_ignore_us_instruments(db_conn: psycopg.Connection) -> None:
    url = _test_db_url()
    conn = db_conn
    try:
        conn.execute("DROP SCHEMA IF EXISTS gold CASCADE")
        upsert_instruments(
            conn,
            [
                InstrumentInfo("VNINDEX", "INDEX", "VN-Index", "index", 2),
                InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0),
            ],
        )
        us_sym = seed_us_symbol(conn, trading_date=VN_DATE, is_trading_day=True)
        # Also seed a US index symbol to verify benchmark_daily only reads market='vn'.
        conn.execute(
            """
            INSERT INTO instruments
              (symbol, exchange, name, kind, price_scale, status, market, currency)
            VALUES ('HNXINDEX', 'NYSE', 'S&P 500', 'index', 2, 'listed', 'us', 'USD')
            """
        )
        upsert_daily_bars(
            conn,
            [
                DailyBar("VNINDEX", VN_DATE, 125000, 126000, 124500, 125500, 1000, "test"),
                DailyBar("FPT", VN_DATE, 45000, 46000, 44500, 45500, 1000, "test"),
                DailyBar(us_sym, VN_DATE, 18000, 18500, 17900, 18200, 500, "test"),
                DailyBar("HNXINDEX", VN_DATE, 500000, 501000, 499000, 500500, 1000, "test"),
            ],
        )
        for sym in ("FPT", us_sym):
            conn.execute(
                "INSERT INTO company_profiles (symbol, company_type, issue_shares, source)"
                " VALUES (%s, 'normal', 1000000, 'vietcap')",
                (sym,),
            )
            conn.execute(
                "INSERT INTO financial_statements ("
                " symbol, period_type, fiscal_year, fiscal_quarter,"
                " statement, item_code, value"
                ") VALUES (%s, 'quarter', 2030, 1, 'income_statement', 'isa22', 500000000)",
                (sym,),
            )
        # An old US cash dividend must not make VN dividend_coverage appear >= 365 days.
        conn.execute(
            """
            INSERT INTO corporate_actions
              (symbol, kind, ex_date, cash_per_share, source, status)
            VALUES
              (%s, 'cash_dividend', %s, 25, 'manual', 'manual')
            """,
            (us_sym, VN_DATE - datetime.timedelta(days=400)),
        )
        conn.commit()
        settings = Settings.from_env({"DATABASE_URL": url})
        screener_outcome = build_screener(settings)
        assert screener_outcome.status == "success"
        bench_res = run_dbt(["build", "--select", "+benchmark_daily"], url)
        assert bench_res.success is True, bench_res.failed_nodes
        assert conn.execute(
            "SELECT symbol FROM gold.screener_snapshot ORDER BY symbol"
        ).fetchall() == [("FPT",)]
        assert conn.execute(
            "SELECT symbol FROM gold.screener_snapshot_history ORDER BY symbol"
        ).fetchall() == [("FPT",)]
        assert conn.execute(
            "SELECT count(*) FROM gold.int_technicals WHERE symbol = %s", (us_sym,)
        ).fetchone() == (0,)
        assert conn.execute(
            "SELECT count(*) FROM gold.int_fundamentals_ttm WHERE symbol = %s", (us_sym,)
        ).fetchone() == (0,)
        assert conn.execute(
            "SELECT count(*) FROM gold.stg_quarterly_items WHERE symbol = %s", (us_sym,)
        ).fetchone() == (0,)
        assert conn.execute(
            "SELECT dividend_ttm_per_share FROM gold.screener_snapshot WHERE symbol = 'FPT'"
        ).fetchone() == (None,)
        assert conn.execute(
            "SELECT symbol FROM gold.benchmark_daily ORDER BY symbol"
        ).fetchall() == [("VNINDEX",)]
    finally:
        conn.rollback()
        conn.execute("DROP SCHEMA IF EXISTS gold CASCADE")
        conn.commit()


def test_vn_instrument_updates_do_not_reclassify_us_stock(db_conn: psycopg.Connection) -> None:
    us_sym = seed_us_symbol(db_conn)
    assert upsert_instruments(db_conn, [InstrumentInfo(us_sym, "HOSE", "bad", "stock", 0)]) == 0
    assert db_conn.execute(
        "SELECT market, exchange, price_scale FROM instruments WHERE symbol = %s", (us_sym,)
    ).fetchone() == ("us", "NASDAQ", 2)


def test_reference_loaders_ignore_us_data(db_conn: psycopg.Connection) -> None:
    us_sym = seed_us_symbol(db_conn)
    _seed_vn_stock(db_conn)
    for symbol in ("FPT", us_sym):
        upsert_daily_bars(db_conn, [DailyBar(symbol, VN_DATE, 110, 115, 95, 104, 20, "test")])
        db_conn.execute(
            """INSERT INTO reference_prices (symbol, trading_date, ref, ceil, floor, source)
               VALUES (%s, %s, 104, 110, 98, 'test')""",
            (symbol, VN_DATE_NEXT),
        )
    assert load_reference_prices(db_conn, VN_DATE_NEXT) == {"FPT": 104}
    assert list(load_seeded_limits(db_conn, VN_DATE_NEXT)) == ["FPT"]


def test_vn_stream_plan_excludes_us_before_seeding(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    us_sym = seed_us_symbol(db_conn)
    _seed_vn_stock(db_conn)
    with (
        patch.object(cli, "connect", return_value=nullcontext(db_conn)),
        patch.object(cli, "seed_missing_references") as seed,
    ):
        market = cli.load_vn_market(_settings(tmp_path), ["FPT", us_sym], trading_date=VN_DATE)
        assert market.symbols == ["FPT"]
        assert market.standby_symbols == ["FPT"]
        assert seed.call_args.args[1] == ["FPT"]

        standby_market = cli.load_vn_market(
            _settings(tmp_path),
            ["FPT"],
            trading_date=VN_DATE,
            standby_requested=["FPT", us_sym.lower()],
        )
        assert standby_market.symbols == ["FPT"]
        assert standby_market.standby_symbols == ["FPT"]


def test_vn_manual_actions_skip_us(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    us_sym = seed_us_symbol(db_conn)
    _seed_vn_stock(db_conn)
    path = tmp_path / "manual.csv"
    path.write_text(
        ",".join(EXPECTED_HEADERS)
        + "\n"
        + "".join(f"{symbol},cash_dividend,{VN_DATE},,,10,,,note\n" for symbol in ("FPT", us_sym)),
        encoding="utf-8",
    )
    result = cli._import_corporate_actions(db_conn, argparse.Namespace(file=path))
    assert result.status == "success"
    assert db_conn.execute("SELECT symbol FROM corporate_action_observations").fetchall() == [
        ("FPT",)
    ]
    assert db_conn.execute("SELECT symbol FROM corporate_actions").fetchall() == [("FPT",)]


def test_vn_competition_eligibility_excludes_us_fills(db_conn: psycopg.Connection) -> None:
    us_sym = seed_us_symbol(db_conn)
    _seed_vn_stock(db_conn, "SEA01")
    _seed_vn_stock(db_conn, "SEA02")
    user_id = _create_user(db_conn)
    season_id = season._create_season(db_conn, f"isolation-{uuid.uuid4().hex[:8]}")
    try:
        account_id = season._create_entry(db_conn, season_id, user_id)
        season._seed_nav_series(db_conn, account_id, [(season.DAY_1, 100, 100, Decimal("1.0"))])
        season._seed_fills(db_conn, account_id, ["SEA01", "SEA02", "SEA01", "SEA02", us_sym])
        season.compute_season_standings(db_conn, season.DAY_1)
        result = season._fetch_standings(db_conn, season_id, season.DAY_1)
        assert result[user_id][3:] == (4, 2, False)
    finally:
        db_conn.rollback()
        db_conn.execute("DELETE FROM seasons WHERE id = %s", (season_id,))
        db_conn.execute("DELETE FROM users WHERE id = %s", (user_id,))
        db_conn.commit()


def test_vn_jobs_and_loaders_ignore_eu_jp_baskets(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    """S16: the XETRA and TSE baskets live beside VN in `instruments`; VN readers never see them."""
    _seed_vn_stock(db_conn)
    seed_market_universe(db_conn, "xetra")
    seed_market_universe(db_conn, "tse")
    foreign = {"SAP.DE", "7203.T", "GDAXI.DE", "N225.T"}

    assert [inst.symbol for inst in list_instruments(db_conn)] == ["FPT"]
    assert foreign.isdisjoint(load_universe(db_conn, EXCHANGES))
    assert foreign.isdisjoint(load_instruments(db_conn))
    with (
        patch.object(cli, "connect", return_value=nullcontext(db_conn)),
        patch.object(cli, "seed_missing_references"),
    ):
        market = cli.load_vn_market(
            _settings(tmp_path), ["FPT", "SAP.DE", "7203.T"], trading_date=VN_DATE
        )
    assert market.symbols == ["FPT"]

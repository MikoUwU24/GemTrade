import datetime
import os
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, SAFE_DATABASE_NAME
from psycopg.rows import dict_row

from gemtrade_data.screener.dbt_runner import run_dbt

pytestmark = pytest.mark.db

AS_OF = datetime.date(2030, 6, 10)
BILLION = 1_000_000_000
TEST_SYMBOLS = (
    "TSTA",
    "TSTB",
    "TSTM",
    "TSTN1",
    "TSTN2",
    "TSTN3",
    "TSTS",
    "TSTETF",
    "TSTG5",
    "TSTG6",
    "TSTGN",
    "TSTBS",
    "TSTSH",
    "TSTMU",
    "TSTMO",
    "TSTM20",
    "TSTDIV",
)
REPO_ROOT = Path(__file__).resolve().parents[2]
API_FIXTURE_DDL = REPO_ROOT / "apps" / "api" / "test-fixtures" / "gold-screener-snapshot.sql"


def _test_db_url() -> str:
    return os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)


def _insert_bar(
    conn: psycopg.Connection,
    symbol: str,
    date: datetime.date,
    close: int,
    volume: int = 100_000,
    *,
    high: int | None = None,
    low: int | None = None,
) -> None:
    conn.execute(
        """
        INSERT INTO ohlcv_1d (symbol, date, open, high, low, close, volume, source)
        VALUES (%s, %s, %s, %s, %s, %s, %s, 'test')
        """,
        (
            symbol,
            date,
            close,
            close if high is None else high,
            close if low is None else low,
            close,
            volume,
        ),
    )


def _insert_ind(
    conn: psycopg.Connection,
    symbol: str,
    date: datetime.date,
    *,
    sma20: float | None = None,
    sma50: float | None = None,
    sma200: float | None = None,
    rsi14: float | None = None,
    macd: float | None = None,
    macd_signal: float | None = None,
    bb_upper: float | None = None,
    bb_lower: float | None = None,
    volume_ma20: float | None = None,
) -> None:
    conn.execute(
        """
        INSERT INTO indicators_daily (
          symbol, date, sma20, sma50, sma200, rsi14, macd, macd_signal,
          bb_upper, bb_lower, volume_ma20
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        """,
        (
            symbol,
            date,
            sma20,
            sma50,
            sma200,
            rsi14,
            macd,
            macd_signal,
            bb_upper,
            bb_lower,
            volume_ma20,
        ),
    )


def _insert_corporate_action(
    conn: psycopg.Connection,
    symbol: str,
    ex_date: datetime.date,
    *,
    kind: str = "cash_dividend",
    cash_per_share: int | None = None,
    source: str = "dnse",
    status: str = "confirmed",
) -> None:
    conn.execute(
        """
        INSERT INTO corporate_actions (
          symbol, kind, ex_date, cash_per_share, source, status
        )
        VALUES (%s, %s, %s, %s, %s, %s)
        """,
        (symbol, kind, ex_date, cash_per_share, source, status),
    )


def _insert_fs(
    conn: psycopg.Connection,
    symbol: str,
    year: int,
    quarter: int,
    statement: str,
    item_code: str,
    value: int,
) -> None:
    conn.execute(
        """
        INSERT INTO financial_statements (
          symbol, period_type, fiscal_year, fiscal_quarter, statement, item_code, value
        )
        VALUES (%s, 'quarter', %s, %s, %s, %s, %s)
        """,
        (symbol, year, quarter, statement, item_code, value),
    )


def _cleanup(conn: psycopg.Connection) -> None:
    conn.rollback()
    conn.execute("DROP SCHEMA IF EXISTS gold CASCADE")
    conn.execute("DROP SCHEMA IF EXISTS gold_fixture_check CASCADE")
    for table in (
        "corporate_actions",
        "financial_statements",
        "company_profiles",
        "indicators_daily",
        "ohlcv_1d",
        "instruments",
    ):
        conn.execute(f"DELETE FROM {table} WHERE symbol = ANY(%s)", (list(TEST_SYMBOLS),))
    conn.commit()


def _seed_all(conn: psycopg.Connection) -> None:
    instruments = [
        ("TSTA", "HOSE", "Test Normal", "stock", 0, "listed"),
        ("TSTB", "HOSE", "Test Bank", "stock", 0, "listed"),
        ("TSTM", "HOSE", "Test Missing Q", "stock", 0, "listed"),
        ("TSTN1", "HOSE", "Test Neg EPS", "stock", 0, "listed"),
        ("TSTN2", "HOSE", "Test Neg Equity", "stock", 0, "listed"),
        ("TSTN3", "HOSE", "Test Null Shares", "stock", 0, "listed"),
        ("TSTS", "HOSE", "Test Suspended", "stock", 0, "listed"),
        ("TSTETF", "HOSE", "Test ETF", "etf", 0, "listed"),
        ("TSTG5", "HOSE", "Test GC 5d", "stock", 0, "listed"),
        ("TSTG6", "HOSE", "Test GC 6d", "stock", 0, "listed"),
        ("TSTGN", "HOSE", "Test GC Null", "stock", 0, "listed"),
        ("TSTBS", "HOSE", "Test Mixed BS", "stock", 0, "listed"),
        ("TSTSH", "HOSE", "Test Short History", "stock", 0, "listed"),
        ("TSTMU", "HOSE", "Test MACD Cross", "stock", 0, "listed"),
        ("TSTMO", "HOSE", "Test MACD Old", "stock", 0, "listed"),
        ("TSTM20", "HOSE", "Test MACD Age 20", "stock", 0, "listed"),
        ("TSTDIV", "HOSE", "Test Dividends", "stock", 0, "listed"),
    ]
    with conn.cursor() as cur:
        cur.executemany(
            """
            INSERT INTO instruments (symbol, exchange, name, kind, price_scale, status)
            VALUES (%s, %s, %s, %s, %s, %s)
            """,
            instruments,
        )

    profiles = [
        ("TSTA", "normal", BILLION, "Test Normal", "Technology", "test"),
        ("TSTB", "bank", BILLION, "Test Bank", "Banking", "test"),
        ("TSTM", "normal", BILLION, "Test Missing Q", "Retail", "test"),
        ("TSTN1", "normal", BILLION, "Test Neg EPS", "Retail", "test"),
        ("TSTN2", "normal", BILLION, "Test Neg Equity", "Retail", "test"),
        ("TSTN3", "normal", None, "Test Null Shares", "Retail", "test"),
        ("TSTS", "normal", BILLION, "Test Suspended", "Retail", "test"),
        ("TSTBS", "normal", BILLION, "Test Mixed BS", "Retail", "test"),
    ]
    with conn.cursor() as cur:
        cur.executemany(
            """
            INSERT INTO company_profiles (
              symbol, company_type, issue_shares, name_vi, industry, source
            )
            VALUES (%s, %s, %s, %s, %s, %s)
            """,
            profiles,
        )

    # TSTA: normal company with 300 bars (offset 299..0), 4 consecutive quarters + YoY prior quarter
    for offset in range(299, 1, -1):
        day = AS_OF - datetime.timedelta(days=offset)
        close = 20_000 - offset * 10
        high = close + 100
        low = close - 100
        if offset == 100:
            high = 25_000
        elif offset == 200:
            low = 12_000
        elif offset == 259:
            # 260th bar (bar_rank = 260): outside the 252-bar window
            high = 99_000
            low = 1_000
        _insert_bar(conn, "TSTA", day, close, 100_000, high=high, low=low)
    _insert_bar(conn, "TSTA", AS_OF - datetime.timedelta(days=1), 19_500, 300_000)
    _insert_bar(conn, "TSTA", AS_OF, 20_000, 500_000)
    _insert_ind(
        conn,
        "TSTA",
        AS_OF - datetime.timedelta(days=1),
        sma20=19_600.0,
        sma50=19_000.0,
        sma200=18_000.0,
        rsi14=55.0,
        macd=1.0,
        macd_signal=1.5,
        bb_upper=20_800.0,
        bb_lower=18_400.0,
        volume_ma20=250_000.0,
    )
    _insert_ind(
        conn,
        "TSTA",
        AS_OF,
        sma20=19_800.0,
        sma50=19_200.0,
        sma200=18_000.0,
        rsi14=62.5,
        macd=2.0,
        macd_signal=1.5,
        bb_upper=21_000.0,
        bb_lower=18_600.0,
        volume_ma20=250_000.0,
    )
    tsta_quarters = [
        (2025, 4, 100 * BILLION),
        (2026, 1, 200 * BILLION),
        (2026, 2, 300 * BILLION),
        (2026, 3, 400 * BILLION),
    ]
    for year, qtr, net_inc in tsta_quarters:
        _insert_fs(conn, "TSTA", year, qtr, "income_statement", "isa22", net_inc)
        _insert_fs(conn, "TSTA", year, qtr, "income_statement", "isa3", 2_500 * BILLION)
        _insert_fs(conn, "TSTA", year, qtr, "income_statement", "isa5", 500 * BILLION)
    # YoY comparison quarter Q3/2025
    _insert_fs(conn, "TSTA", 2025, 3, "income_statement", "isa22", 200 * BILLION)
    _insert_fs(conn, "TSTA", 2025, 3, "income_statement", "isa3", 2_000 * BILLION)
    _insert_fs(conn, "TSTA", 2026, 3, "balance_sheet", "bsa78", 5_000 * BILLION)
    _insert_fs(conn, "TSTA", 2026, 3, "balance_sheet", "bsa53", 10_000 * BILLION)

    # TSTB: bank uses isb38 for revenue, gross_margin must stay NULL even if isa5 exists
    _insert_bar(conn, "TSTB", AS_OF, 20_000, 100_000)
    for year, qtr in ((2025, 4), (2026, 1), (2026, 2), (2026, 3)):
        _insert_fs(conn, "TSTB", year, qtr, "income_statement", "isa22", 100 * BILLION)
        _insert_fs(conn, "TSTB", year, qtr, "income_statement", "isb38", 500 * BILLION)
        _insert_fs(conn, "TSTB", year, qtr, "income_statement", "isa5", 100 * BILLION)
    _insert_fs(conn, "TSTB", 2026, 3, "balance_sheet", "bsa78", 4_000 * BILLION)
    _insert_fs(conn, "TSTB", 2026, 3, "balance_sheet", "bsa53", 40_000 * BILLION)

    # TSTM: missing Q2/2026 in the middle of the 4-quarter window
    _insert_bar(conn, "TSTM", AS_OF, 10_000, 100_000)
    for year, qtr in ((2025, 3), (2025, 4), (2026, 1), (2026, 3)):
        _insert_fs(conn, "TSTM", year, qtr, "income_statement", "isa22", 100 * BILLION)
    _insert_fs(conn, "TSTM", 2026, 3, "balance_sheet", "bsa78", 1_000 * BILLION)

    # TSTN1: negative EPS + non-positive prior YoY denominator
    _insert_bar(conn, "TSTN1", AS_OF, 10_000, 100_000)
    for year, qtr in ((2025, 4), (2026, 1), (2026, 2), (2026, 3)):
        _insert_fs(conn, "TSTN1", year, qtr, "income_statement", "isa22", -100 * BILLION)
        _insert_fs(conn, "TSTN1", year, qtr, "income_statement", "isa3", 500 * BILLION)
    _insert_fs(conn, "TSTN1", 2025, 3, "income_statement", "isa22", -50 * BILLION)
    _insert_fs(conn, "TSTN1", 2025, 3, "income_statement", "isa3", 0)
    _insert_fs(conn, "TSTN1", 2026, 3, "balance_sheet", "bsa78", 1_000 * BILLION)

    # TSTN2: negative equity
    _insert_bar(conn, "TSTN2", AS_OF, 10_000, 100_000)
    for year, qtr in ((2025, 4), (2026, 1), (2026, 2), (2026, 3)):
        _insert_fs(conn, "TSTN2", year, qtr, "income_statement", "isa22", 100 * BILLION)
    _insert_fs(conn, "TSTN2", 2026, 3, "balance_sheet", "bsa78", -500 * BILLION)

    # TSTN3: issue_shares is NULL
    _insert_bar(conn, "TSTN3", AS_OF, 10_000, 100_000)
    for year, qtr in ((2025, 4), (2026, 1), (2026, 2), (2026, 3)):
        _insert_fs(conn, "TSTN3", year, qtr, "income_statement", "isa22", 100 * BILLION)
    _insert_fs(conn, "TSTN3", 2026, 3, "balance_sheet", "bsa78", 1_000 * BILLION)

    # TSTBS: Q4/2026 has only balance sheet, Q1-Q3/2026 have income statement (only 3 income Qs)
    _insert_bar(conn, "TSTBS", AS_OF, 10_000, 100_000)
    for year, qtr in ((2026, 1), (2026, 2), (2026, 3)):
        _insert_fs(conn, "TSTBS", year, qtr, "income_statement", "isa22", 100 * BILLION)
        _insert_fs(conn, "TSTBS", year, qtr, "income_statement", "isa3", 500 * BILLION)
    _insert_fs(conn, "TSTBS", 2026, 4, "balance_sheet", "bsa78", 2_000 * BILLION)
    _insert_fs(conn, "TSTBS", 2026, 4, "balance_sheet", "bsa53", 4_000 * BILLION)

    # TSTS: last bar is 3 sessions before AS_OF
    _insert_bar(conn, "TSTS", AS_OF - datetime.timedelta(days=3), 15_000, 50_000)

    # TSTETF: ETF without fundamentals, with technicals (macd not crossing up)
    _insert_bar(conn, "TSTETF", AS_OF - datetime.timedelta(days=1), 24_000, 80_000)
    _insert_bar(conn, "TSTETF", AS_OF, 25_000, 100_000)
    _insert_ind(
        conn,
        "TSTETF",
        AS_OF - datetime.timedelta(days=1),
        sma50=23_000.0,
        sma200=26_000.0,
        rsi14=48.0,
        macd=1.0,
        macd_signal=2.0,
        volume_ma20=200_000.0,
    )
    _insert_ind(
        conn,
        "TSTETF",
        AS_OF,
        sma50=23_500.0,
        sma200=26_000.0,
        rsi14=50.0,
        macd=1.2,
        macd_signal=2.0,
        volume_ma20=200_000.0,
    )

    # Golden cross 5-session window:
    # Sessions: day -6 .. day 0 (7 sessions). Last 5 sessions are day -4 .. day 0.
    # TSTG5 crosses on day -4 (day -5: 99<=100, day -4: 101>100) -> True
    # TSTG6 crosses on day -5 (day -6: 99<=100, day -5: 101>100) -> False
    # TSTGN has NULL sma50 -> NULL
    for offset in range(-6, 1):
        day = AS_OF + datetime.timedelta(days=offset)
        _insert_bar(conn, "TSTG5", day, 10_000, 10_000)
        _insert_bar(conn, "TSTG6", day, 10_000, 10_000)
        _insert_bar(conn, "TSTGN", day, 10_000, 10_000)

        _insert_ind(
            conn,
            "TSTG5",
            day,
            sma50=99.0 if offset < -4 else 101.0,
            sma200=100.0,
        )
        _insert_ind(
            conn,
            "TSTG6",
            day,
            sma50=99.0 if offset < -5 else 101.0,
            sma200=100.0,
        )
        _insert_ind(conn, "TSTGN", day, sma50=None, sma200=100.0)

    # TSTSH: short history with 15 bars (AS_OF - 14 .. AS_OF)
    for offset in range(14, -1, -1):
        day = AS_OF - datetime.timedelta(days=offset)
        _insert_bar(conn, "TSTSH", day, 15_000 + offset * 10, 50_000)

    # TSTMU: 25 bars; MACD crosses down at AS_OF - 7 (age 7) and crosses up at AS_OF - 3 (age 3)
    # TSTMO: 25 bars; MACD crosses up at AS_OF - 21 (age 21, beyond the 0..20 window -> None)
    # TSTM20: 25 bars; MACD crosses up at AS_OF - 20 (age 20, last age inside the window)
    for offset in range(24, -1, -1):
        day = AS_OF - datetime.timedelta(days=offset)
        _insert_bar(conn, "TSTMU", day, 10_000, 10_000)
        _insert_bar(conn, "TSTMO", day, 10_000, 10_000)
        _insert_bar(conn, "TSTM20", day, 10_000, 10_000)

        if offset > 7:
            mu_macd, mu_sig = 2.0, 1.0
        elif offset > 3:
            mu_macd, mu_sig = 0.5, 1.0
        else:
            mu_macd, mu_sig = 2.0, 1.0
        _insert_ind(conn, "TSTMU", day, macd=mu_macd, macd_signal=mu_sig)

        if offset > 21:
            mo_macd, mo_sig = 0.5, 1.0
        else:
            mo_macd, mo_sig = 2.0, 1.0
        _insert_ind(conn, "TSTMO", day, macd=mo_macd, macd_signal=mo_sig)

        m20_macd = 0.5 if offset > 20 else 2.0
        _insert_ind(conn, "TSTM20", day, macd=m20_macd, macd_signal=1.0)

    # TSTDIV: 2 valid cash dividends inside (AS_OF - 365, AS_OF], 1 outside, 1 conflict
    _insert_bar(conn, "TSTDIV", AS_OF, 30_000, 100_000)
    _insert_corporate_action(
        conn,
        "TSTDIV",
        AS_OF - datetime.timedelta(days=30),
        cash_per_share=1_000,
        status="confirmed",
    )
    _insert_corporate_action(
        conn,
        "TSTDIV",
        AS_OF - datetime.timedelta(days=200),
        cash_per_share=1_500,
        status="single_source",
    )
    _insert_corporate_action(
        conn,
        "TSTDIV",
        AS_OF - datetime.timedelta(days=365),
        cash_per_share=500,
        status="confirmed",
    )
    _insert_corporate_action(
        conn,
        "TSTDIV",
        AS_OF - datetime.timedelta(days=60),
        cash_per_share=2_000,
        status="conflict",
    )

    conn.commit()


@pytest.fixture(scope="module")
def snapshot_rows() -> Iterator[dict[str, dict[str, Any]]]:
    url = _test_db_url()
    try:
        conn = psycopg.connect(url, autocommit=False, connect_timeout=3)
    except psycopg.OperationalError as exc:
        pytest.skip(f"test database unreachable ({exc}); run `pnpm db:test:prepare`")

    row = conn.execute("SELECT current_database()").fetchone()
    if (row[0] if row else None) != SAFE_DATABASE_NAME:
        conn.close()
        pytest.fail(f"refusing to run screener DB test on {row!r}")

    try:
        _cleanup(conn)
        _seed_all(conn)
        result = run_dbt(["build"], url)
        assert result.success is True, f"dbt build failed: {result.failed_nodes}"

        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                "SELECT * FROM gold.screener_snapshot WHERE symbol = ANY(%s)",
                (list(TEST_SYMBOLS),),
            )
            by_symbol = {str(r["symbol"]): dict(r) for r in cur.fetchall()}
        # Release AccessShareLock on gold.screener_snapshot before tests run another dbt build.
        conn.commit()
        yield by_symbol
    finally:
        _cleanup(conn)
        conn.close()


def test_normal_company_ratios(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    row = snapshot_rows["TSTA"]
    assert row["as_of"] == AS_OF
    assert row["price_date"] == AS_OF
    assert float(row["price"]) == pytest.approx(20_000.0, rel=1e-9)
    # price_scale 0 means whole VND: no trailing fractional digits from the scale division.
    assert row["price"].as_tuple().exponent == 0
    assert float(row["eps_ttm"]) == pytest.approx(1_000.0, rel=1e-9)
    assert float(row["pe"]) == pytest.approx(20.0, rel=1e-9)
    assert float(row["market_cap"]) == pytest.approx(2e13, rel=1e-9)
    assert float(row["pb"]) == pytest.approx(4.0, rel=1e-9)
    assert float(row["roe"]) == pytest.approx(0.2, rel=1e-9)
    assert float(row["roa"]) == pytest.approx(0.1, rel=1e-9)
    assert float(row["net_margin"]) == pytest.approx(0.1, rel=1e-9)
    assert float(row["gross_margin"]) == pytest.approx(0.2, rel=1e-9)


def test_bank_gross_margin_null_and_revenue_item(
    snapshot_rows: dict[str, dict[str, Any]],
) -> None:
    row = snapshot_rows["TSTB"]
    assert row["gross_margin"] is None
    assert float(row["revenue_ttm"]) == pytest.approx(2_000 * BILLION, rel=1e-9)
    assert float(row["net_margin"]) == pytest.approx(0.2, rel=1e-9)


def test_missing_quarter_breaks_ttm(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    row = snapshot_rows["TSTM"]
    assert row["net_income_ttm"] is None
    assert row["eps_ttm"] is None
    assert row["pe"] is None
    assert row["roe"] is None


def test_mixed_balance_sheet_quarter_does_not_fake_ttm(
    snapshot_rows: dict[str, dict[str, Any]],
) -> None:
    row = snapshot_rows["TSTBS"]
    assert row["net_income_ttm"] is None
    assert row["revenue_ttm"] is None
    assert row["eps_ttm"] is None
    assert row["pe"] is None
    assert row["roe"] is None
    assert float(row["equity"]) == pytest.approx(2_000 * BILLION, rel=1e-9)
    assert float(row["pb"]) == pytest.approx(5.0, rel=1e-9)
    # The reported quarter labels the income-statement window, not the newer balance sheet.
    assert row["latest_fiscal_year"] == 2026
    assert row["latest_fiscal_quarter"] == 3


def test_non_positive_denominators(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    neg_eps = snapshot_rows["TSTN1"]
    assert float(neg_eps["eps_ttm"]) < 0
    assert neg_eps["pe"] is None

    neg_eq = snapshot_rows["TSTN2"]
    assert neg_eq["pb"] is None
    assert neg_eq["roe"] is None

    null_shares = snapshot_rows["TSTN3"]
    assert null_shares["market_cap"] is None
    assert null_shares["eps_ttm"] is None
    assert null_shares["pe"] is None


def test_suspended_symbol_uses_last_bar(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    row = snapshot_rows["TSTS"]
    assert row["as_of"] == AS_OF
    assert row["price_date"] == AS_OF - datetime.timedelta(days=3)
    assert float(row["price"]) == pytest.approx(15_000.0, rel=1e-9)


def test_etf_has_no_fundamentals(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    row = snapshot_rows["TSTETF"]
    assert row["kind"] == "etf"
    for col in (
        "company_type",
        "industry",
        "issue_shares",
        "market_cap",
        "latest_fiscal_year",
        "latest_fiscal_quarter",
        "net_income_ttm",
        "revenue_ttm",
        "eps_ttm",
        "equity",
        "total_assets",
        "pe",
        "pb",
        "roe",
        "roa",
        "net_margin",
        "gross_margin",
        "revenue_growth_yoy",
        "profit_growth_yoy",
    ):
        assert row[col] is None, f"expected {col} to be NULL for ETF"
    assert row["rsi14"] == pytest.approx(50.0, rel=1e-9)
    assert row["sma200"] == pytest.approx(26_000.0, rel=1e-9)
    assert row["above_sma200"] is False


def test_yoy_growth(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    tsta = snapshot_rows["TSTA"]
    assert float(tsta["revenue_growth_yoy"]) == pytest.approx(0.25, rel=1e-9)
    assert float(tsta["profit_growth_yoy"]) == pytest.approx(1.0, rel=1e-9)

    neg = snapshot_rows["TSTN1"]
    assert neg["profit_growth_yoy"] is None
    assert neg["revenue_growth_yoy"] is None


def test_golden_cross_window(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    assert snapshot_rows["TSTG5"]["golden_cross_5d"] is True
    assert snapshot_rows["TSTG6"]["golden_cross_5d"] is False
    assert snapshot_rows["TSTGN"]["golden_cross_5d"] is None


def test_macd_cross_up_and_vol_ratio(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    tsta = snapshot_rows["TSTA"]
    assert tsta["macd_cross_up"] is True
    assert tsta["vol_ratio_20d"] == pytest.approx(2.0, rel=1e-9)

    etf = snapshot_rows["TSTETF"]
    assert etf["macd_cross_up"] is False
    assert etf["vol_ratio_20d"] == pytest.approx(0.5, rel=1e-9)


def test_history_idempotent(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    assert "TSTA" in snapshot_rows
    url = _test_db_url()
    second = run_dbt(["build"], url)
    assert second.success is True, f"second dbt build failed: {second.failed_nodes}"

    with psycopg.connect(url) as conn:
        counts = conn.execute(
            """
            SELECT symbol, count(*)
            FROM gold.screener_snapshot_history
            WHERE as_of = %s AND symbol = ANY(%s)
            GROUP BY symbol
            """,
            (AS_OF, list(TEST_SYMBOLS)),
        ).fetchall()
    assert len(counts) == len(TEST_SYMBOLS)
    assert all(count == 1 for _, count in counts)


def test_lookback_closes_and_52w(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    row = snapshot_rows["TSTA"]
    assert float(row["close_5d_ago"]) == pytest.approx(19_950.0, rel=1e-9)
    assert float(row["close_21d_ago"]) == pytest.approx(19_790.0, rel=1e-9)
    assert float(row["close_63d_ago"]) == pytest.approx(19_370.0, rel=1e-9)
    # 260th bar had high=99_000 and low=1_000, outside the 252-bar window.
    assert float(row["high_52w"]) == pytest.approx(25_000.0, rel=1e-9)
    assert float(row["low_52w"]) == pytest.approx(12_000.0, rel=1e-9)
    assert row["sma20"] == pytest.approx(19_800.0, rel=1e-9)
    assert row["sma50"] == pytest.approx(19_200.0, rel=1e-9)
    assert row["bb_upper"] == pytest.approx(21_000.0, rel=1e-9)
    assert row["bb_lower"] == pytest.approx(18_600.0, rel=1e-9)


def test_short_history_nulls(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    row = snapshot_rows["TSTSH"]
    assert float(row["close_5d_ago"]) == pytest.approx(15_050.0, rel=1e-9)
    assert row["close_21d_ago"] is None
    assert row["close_63d_ago"] is None
    assert row["avg_traded_value_20d"] is None


def test_avg_traded_value_20d(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    row = snapshot_rows["TSTA"]
    # Hand-calculated average of close * volume over the last 20 bars:
    # (20_000*500_000 + 19_500*300_000 + sum((20_000 - 10*k)*100_000 for k=2..19)) / 20
    assert float(row["avg_traded_value_20d"]) == pytest.approx(2_583_050_000.0, rel=1e-9)


def test_macd_cross_age(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    cross = snapshot_rows["TSTMU"]
    assert cross["macd_cross_up_age"] == 3
    assert cross["macd_cross_down_age"] == 7

    old = snapshot_rows["TSTMO"]
    assert old["macd_cross_up_age"] is None
    assert old["macd_cross_down_age"] is None

    boundary = snapshot_rows["TSTM20"]
    assert boundary["macd_cross_up_age"] == 20
    assert boundary["macd_cross_down_age"] is None


def test_dividend_ttm(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    assert float(snapshot_rows["TSTDIV"]["dividend_ttm_per_share"]) == pytest.approx(
        2_500.0, rel=1e-9
    )
    assert float(snapshot_rows["TSTB"]["dividend_ttm_per_share"]) == pytest.approx(0.0, rel=1e-9)
    assert snapshot_rows["TSTETF"]["dividend_ttm_per_share"] is None


def test_dividend_ttm_null_without_full_year_of_history(
    snapshot_rows: dict[str, dict[str, Any]],
) -> None:
    """corporate_actions only starts at the first sync: before a full year is covered,
    "no dividend row" is unknown, not zero (BR-82)."""
    assert "TSTDIV" in snapshot_rows
    url = _test_db_url()
    with psycopg.connect(url, autocommit=False) as conn:
        conn.execute(
            "DELETE FROM corporate_actions WHERE symbol = 'TSTDIV' AND ex_date = %s",
            (AS_OF - datetime.timedelta(days=365),),
        )
        row = conn.execute(
            "SELECT min(ex_date) FROM corporate_actions WHERE kind = 'cash_dividend'"
        ).fetchone()
        conn.commit()
        assert row is not None
        assert row[0] == AS_OF - datetime.timedelta(days=200), (
            f"unexpected cash_dividend rows in the test DB (min ex_date {row[0]})"
        )

        result = run_dbt(["run", "--select", "screener_snapshot"], url)
        assert result.success is True, f"dbt run failed: {result.failed_nodes}"

        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                "SELECT symbol, dividend_ttm_per_share FROM gold.screener_snapshot"
                " WHERE symbol = ANY(%s)",
                (["TSTDIV", "TSTB"],),
            )
            rebuilt = {str(r["symbol"]): r["dividend_ttm_per_share"] for r in cur.fetchall()}
        conn.commit()

    assert rebuilt == {"TSTDIV": None, "TSTB": None}


def test_api_fixture_matches_model(snapshot_rows: dict[str, dict[str, Any]]) -> None:
    assert "TSTA" in snapshot_rows
    ddl = API_FIXTURE_DDL.read_text(encoding="utf-8")
    assert "gold.screener_snapshot" in ddl
    assert "gold.screener_snapshot_history" in ddl

    url = _test_db_url()
    with psycopg.connect(url, autocommit=False) as conn:
        try:
            conn.execute("DROP SCHEMA IF EXISTS gold_fixture_check CASCADE")
            conn.execute("CREATE SCHEMA gold_fixture_check")
            conn.execute(ddl.replace("gold.", "gold_fixture_check."))
            for table_name in ("screener_snapshot", "screener_snapshot_history"):
                model_cols = conn.execute(
                    """
                    SELECT column_name, data_type
                    FROM information_schema.columns
                    WHERE table_schema = 'gold' AND table_name = %s
                    ORDER BY ordinal_position
                    """,
                    (table_name,),
                ).fetchall()
                fixture_cols = conn.execute(
                    """
                    SELECT column_name, data_type
                    FROM information_schema.columns
                    WHERE table_schema = 'gold_fixture_check' AND table_name = %s
                    ORDER BY ordinal_position
                    """,
                    (table_name,),
                ).fetchall()
                assert model_cols, f"expected dbt model gold.{table_name} to exist"
                assert fixture_cols == model_cols, f"fixture mismatch for gold.{table_name}"
        finally:
            conn.rollback()
            conn.execute("DROP SCHEMA IF EXISTS gold_fixture_check CASCADE")
            conn.commit()

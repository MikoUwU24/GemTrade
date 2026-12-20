import os
from collections.abc import Iterator
from pathlib import Path

import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, SAFE_DATABASE_NAME, TRUNCATE_SQL

from gemtrade_data import cli
from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.international.seed import (
    DEFAULT_US_UNIVERSE_CSV,
    US_INDEX_SYMBOL,
    US_REALTIME_COUNT,
    US_REALTIME_GROUP,
    US_UNIVERSE_GROUP,
    load_us_universe_csv,
    seed_international,
)


def _write_csv(path: Path, rows: list[tuple[str, str, str, str, str]]) -> Path:
    lines = [
        "# frozen 2026-12-12; S&P 500 \u222a Nasdaq-100; source: test",
        "symbol,name,exchange,sector,realtime",
        *(f"{sym},{name},{exch},{sector},{rt}" for sym, name, exch, sector, rt in rows),
    ]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def _sample_rows(
    *,
    realtime_count: int = US_REALTIME_COUNT,
    extra_non_realtime: tuple[str, ...] = ("EXTRA.US",),
) -> list[tuple[str, str, str, str, str]]:
    rows: list[tuple[str, str, str, str, str]] = []
    for idx in range(1, realtime_count + 1):
        exchange = "NASDAQ" if idx % 2 == 0 else "NYSE"
        rows.append((f"RT{idx:02d}.US", f"Realtime {idx}", exchange, "Information Technology", "1"))
    for sym in extra_non_realtime:
        rows.append((sym, f"Stock {sym}", "NYSE", "Financials", "0"))
    return rows


@pytest.fixture
def clean_committed_db(db_conn: psycopg.Connection) -> Iterator[psycopg.Connection]:
    try:
        yield db_conn
    finally:
        db_conn.rollback()
        db_name = db_conn.execute("SELECT current_database()").fetchone()
        if db_name is not None and db_name[0] == SAFE_DATABASE_NAME:
            db_conn.execute(TRUNCATE_SQL)
            db_conn.commit()


def test_committed_us_universe_csv_is_valid() -> None:
    assert DEFAULT_US_UNIVERSE_CSV.is_file()
    first_line = DEFAULT_US_UNIVERSE_CSV.read_text(encoding="utf-8").splitlines()[0]
    assert first_line == (
        "# frozen 2026-12-12; S&P 500 \u222a Nasdaq-100; source: public index constituent lists"
    )

    rows = load_us_universe_csv(DEFAULT_US_UNIVERSE_CSV)
    symbols = {row.symbol for row in rows}
    realtime_rows = [row for row in rows if row.realtime]

    assert len(rows) >= 500
    assert len(symbols) == len(rows)
    assert len(realtime_rows) == US_REALTIME_COUNT
    assert "AAPL.US" in symbols
    assert "BRK.B.US" in symbols
    assert "BF.B.US" in symbols
    assert US_INDEX_SYMBOL not in symbols
    assert all(row.exchange in ("NYSE", "NASDAQ") for row in rows)
    assert all(row.name and row.sector for row in rows)


def test_cli_parses_seed_international_us() -> None:
    args = cli._parse_args(["seed-international", "--market", "us"])
    assert args.command == "seed-international"
    assert args.market == "us"
    assert args.csv is None

    custom = cli._parse_args(
        ["seed-international", "--market", "us", "--csv", "seeds/us_universe.csv"]
    )
    assert custom.csv == Path("seeds/us_universe.csv")

    with pytest.raises(SystemExit):
        cli._parse_args(["seed-international", "--market", "vn"])


@pytest.mark.db
def test_seed_us_universe_inserts_instruments_index_and_groups(
    db_conn: psycopg.Connection,
) -> None:
    upsert_instruments(db_conn, [InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)])
    csv_rows = load_us_universe_csv(DEFAULT_US_UNIVERSE_CSV)

    outcome = seed_international(db_conn, market="us")

    assert outcome.status == "success"
    assert outcome.rows == len(csv_rows) + 1

    us_stocks = db_conn.execute(
        "SELECT symbol, exchange, kind, price_scale, status, market, currency"
        " FROM instruments WHERE market = 'us' AND kind = 'stock' ORDER BY symbol"
    ).fetchall()
    assert len(us_stocks) == len(csv_rows)
    assert all(
        exch in ("NYSE", "NASDAQ")
        and kind == "stock"
        and scale == 2
        and status == "listed"
        and market == "us"
        and currency == "USD"
        for _, exch, kind, scale, status, market, currency in us_stocks
    )

    gspc = db_conn.execute(
        "SELECT exchange, name, kind, price_scale, status, market, currency"
        " FROM instruments WHERE symbol = %s",
        (US_INDEX_SYMBOL,),
    ).fetchone()
    assert gspc == ("INDEX", "S&P 500", "index", 2, "listed", "us", "USD")

    vn_row = db_conn.execute(
        "SELECT exchange, market, currency, price_scale FROM instruments WHERE symbol = 'FPT'"
    ).fetchone()
    assert vn_row == ("HOSE", "vn", "VND", 0)

    universe_members = {
        row[0]
        for row in db_conn.execute(
            "SELECT symbol FROM instrument_groups WHERE code = %s", (US_UNIVERSE_GROUP,)
        ).fetchall()
    }
    realtime_members = {
        row[0]
        for row in db_conn.execute(
            "SELECT symbol FROM instrument_groups WHERE code = %s", (US_REALTIME_GROUP,)
        ).fetchall()
    }
    assert universe_members == {row.symbol for row in csv_rows}
    assert US_INDEX_SYMBOL not in universe_members
    assert len(realtime_members) == US_REALTIME_COUNT
    assert realtime_members == {row.symbol for row in csv_rows if row.realtime}


@pytest.mark.db
def test_seed_us_universe_stores_the_sector_and_none_for_the_index(
    db_conn: psycopg.Connection,
) -> None:
    seed_international(db_conn, market="us")
    rows = db_conn.execute(
        "SELECT symbol, sector FROM instruments WHERE symbol IN ('AAPL.US', %s) ORDER BY symbol",
        (US_INDEX_SYMBOL,),
    ).fetchall()
    assert rows == [("AAPL.US", "Information Technology"), (US_INDEX_SYMBOL, None)]


@pytest.mark.db
def test_seed_us_universe_rerun_removes_dropped_symbol_from_groups_but_keeps_instrument(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    initial_csv = _write_csv(
        tmp_path / "initial.csv",
        _sample_rows(extra_non_realtime=("DROP.US", "KEEP.US")),
    )
    seed_international(db_conn, market="us", csv_path=initial_csv)

    # Remove DROP.US (non-realtime) and swap RT01.US out of realtime for NEW1.US.
    rerun_rows = [
        row for row in _sample_rows(extra_non_realtime=("KEEP.US",)) if row[0] != "RT01.US"
    ]
    rerun_rows.append(("NEW1.US", "New Realtime", "NASDAQ", "Information Technology", "1"))
    rerun_csv = _write_csv(tmp_path / "rerun.csv", rerun_rows)

    outcome = seed_international(db_conn, market="us", csv_path=rerun_csv)
    assert outcome.status == "success"

    universe_members = {
        row[0]
        for row in db_conn.execute(
            "SELECT symbol FROM instrument_groups WHERE code = %s", (US_UNIVERSE_GROUP,)
        ).fetchall()
    }
    realtime_members = {
        row[0]
        for row in db_conn.execute(
            "SELECT symbol FROM instrument_groups WHERE code = %s", (US_REALTIME_GROUP,)
        ).fetchall()
    }
    assert "DROP.US" not in universe_members
    assert "RT01.US" not in universe_members
    assert "RT01.US" not in realtime_members
    assert "NEW1.US" in universe_members
    assert "NEW1.US" in realtime_members
    assert len(realtime_members) == US_REALTIME_COUNT

    # BR-171: dropped instruments stay in `instruments` so holders can still sell & value them.
    kept = db_conn.execute(
        "SELECT symbol, status, market FROM instruments"
        " WHERE symbol IN ('DROP.US', 'RT01.US') ORDER BY symbol"
    ).fetchall()
    assert kept == [("DROP.US", "listed", "us"), ("RT01.US", "listed", "us")]


@pytest.mark.db
def test_seed_us_universe_rejects_31_realtime_rows(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    bad_csv = _write_csv(tmp_path / "bad_31.csv", _sample_rows(realtime_count=31))
    with pytest.raises(ValueError, match=r"30.*31|31.*30"):
        seed_international(db_conn, market="us", csv_path=bad_csv)
    assert db_conn.execute("SELECT count(*) FROM instruments").fetchone() == (0,)


@pytest.mark.db
def test_seed_us_universe_rejects_duplicate_invalid_exchange_and_missing_suffix(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    base_rows = _sample_rows()

    dup_csv = _write_csv(tmp_path / "dup.csv", [*base_rows, base_rows[0]])
    with pytest.raises(ValueError, match="duplicate"):
        seed_international(db_conn, market="us", csv_path=dup_csv)

    bad_exch_rows = [*base_rows[:-1], ("BADEX.US", "Bad Exch", "BATS", "Financials", "0")]
    bad_exch_csv = _write_csv(tmp_path / "bad_exch.csv", bad_exch_rows)
    with pytest.raises(ValueError, match="exchange"):
        seed_international(db_conn, market="us", csv_path=bad_exch_csv)

    no_suffix_rows = [*base_rows[:-1], ("AAPL", "Apple", "NASDAQ", "Information Technology", "0")]
    no_suffix_csv = _write_csv(tmp_path / "no_suffix.csv", no_suffix_rows)
    with pytest.raises(ValueError, match=r"\.US"):
        seed_international(db_conn, market="us", csv_path=no_suffix_csv)

    assert db_conn.execute("SELECT count(*) FROM instruments").fetchone() == (0,)


@pytest.mark.db
def test_cli_seed_international_us_writes_to_test_db(
    clean_committed_db: psycopg.Connection,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    test_url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    clean_committed_db.commit()
    monkeypatch.setenv("DATABASE_URL", test_url)
    monkeypatch.setenv("BRONZE_URI", str(tmp_path))
    monkeypatch.setenv("GOLD_URI", f"file://{tmp_path / 'gold'}")

    sample_csv = _write_csv(tmp_path / "cli_us.csv", _sample_rows())
    exit_code = cli.main(["seed-international", "--market", "us", "--csv", str(sample_csv)])
    assert exit_code == 0

    row = clean_committed_db.execute(
        "SELECT status, rows FROM job_runs WHERE job = 'seed_international_us' ORDER BY id DESC"
    ).fetchone()
    assert row == ("success", 32)
    assert clean_committed_db.execute(
        "SELECT count(*) FROM instrument_groups WHERE code = %s", (US_REALTIME_GROUP,)
    ).fetchone() == (US_REALTIME_COUNT,)


def _write_csv_with_status(path: Path, rows: list[tuple[str, str, str, str, str, str]]) -> Path:
    lines = [
        "symbol,name,exchange,sector,realtime,status",
        *(",".join(row) for row in rows),
    ]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def _with_status(
    rows: list[tuple[str, str, str, str, str]], delisted: frozenset[str]
) -> list[tuple[str, str, str, str, str, str]]:
    return [(*row, "delisted" if row[0] in delisted else "") for row in rows]


def test_us_universe_csv_reads_an_optional_status_column(tmp_path: Path) -> None:
    rows = _with_status(
        _sample_rows(extra_non_realtime=("GONE.US", "KEEP.US")), frozenset({"GONE.US"})
    )
    parsed = {
        row.symbol: row.status
        for row in load_us_universe_csv(_write_csv_with_status(tmp_path / "s.csv", rows))
    }
    assert parsed["GONE.US"] == "delisted"
    assert parsed["KEEP.US"] == "listed"
    without_column = load_us_universe_csv(_write_csv(tmp_path / "plain.csv", _sample_rows()))
    assert {row.status for row in without_column} == {"listed"}


def test_us_universe_csv_rejects_unknown_status_and_delisted_realtime(tmp_path: Path) -> None:
    bad_status = [(*row, "halted") for row in _sample_rows()]
    with pytest.raises(ValueError, match="invalid status 'halted'"):
        load_us_universe_csv(_write_csv_with_status(tmp_path / "bad.csv", bad_status))
    delisted_realtime = _with_status(_sample_rows(), frozenset({"RT01.US"}))
    with pytest.raises(ValueError, match=r"RT01\.US.*delisted.*realtime"):
        load_us_universe_csv(_write_csv_with_status(tmp_path / "rt.csv", delisted_realtime))


@pytest.mark.db
def test_seed_us_universe_marks_delisted_symbols_and_drops_them_from_the_basket(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    """BR-171 + BR-50: a delisted row becomes `status = 'delisted'` (no orders, frozen at the
    last close, open orders expired by `expire-instruments`) and leaves US_UNIVERSE; relisting
    restores it."""
    rows = _sample_rows(extra_non_realtime=("GONE.US", "KEEP.US"))
    seed_international(
        db_conn,
        market="us",
        csv_path=_write_csv_with_status(
            tmp_path / "d.csv", _with_status(rows, frozenset({"GONE.US"}))
        ),
    )

    status = db_conn.execute("SELECT status FROM instruments WHERE symbol = 'GONE.US'").fetchone()
    universe = {
        row[0]
        for row in db_conn.execute(
            "SELECT symbol FROM instrument_groups WHERE code = %s", (US_UNIVERSE_GROUP,)
        ).fetchall()
    }
    assert status == ("delisted",)
    assert "GONE.US" not in universe
    assert "KEEP.US" in universe

    seed_international(db_conn, market="us", csv_path=_write_csv(tmp_path / "back.csv", rows))
    relisted = db_conn.execute("SELECT status FROM instruments WHERE symbol = 'GONE.US'").fetchone()
    assert relisted == ("listed",)

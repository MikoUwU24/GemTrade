from __future__ import annotations

from pathlib import Path

import psycopg
import pytest

from gemtrade_data.international.market_seed import load_basket_csv, seed_market_universe
from gemtrade_data.international.seed import seed_international

EXPECTED_COUNTS = {"xetra": 40, "lse": 100, "paris": 40, "tse": 225}
SUFFIXES = {"xetra": ".DE", "lse": ".L", "paris": ".PA", "tse": ".T"}
NON_FRENCH_PARIS = {"AIR.PA", "MT.PA", "STLAP.PA", "STMPA.PA", "ERF.PA"}


@pytest.mark.parametrize("market", sorted(EXPECTED_COUNTS))
def test_each_basket_has_the_index_count_and_unique_suffixed_symbols(market: str) -> None:
    rows = load_basket_csv(market)
    symbols = [row.symbol for row in rows]
    assert len(rows) == EXPECTED_COUNTS[market]
    assert len(set(symbols)) == len(symbols)
    assert all(symbol.endswith(SUFFIXES[market]) for symbol in symbols)


def test_yahoo_forms_are_kept_and_paris_flags_ftt() -> None:
    assert "BT-A.L" in {row.symbol for row in load_basket_csv("lse")}
    paris = {row.symbol: row.ftt for row in load_basket_csv("paris")}
    assert paris["MC.PA"] is True
    assert all(paris[symbol] is False for symbol in NON_FRENCH_PARIS)


def _write_csv(tmp_path: Path, body: str) -> Path:
    path = tmp_path / "basket.csv"
    path.write_text("# source: test\nsymbol,name,exchange,sector,status\n" + body, encoding="utf-8")
    return path


@pytest.mark.parametrize(
    ("body", "message"),
    [
        ("VOD.L,Vodafone,XETRA,Telecom,listed\n", "not a xetra stock"),
        ("GDAXI.DE,DAX,XETRA,Index,listed\n", "not a xetra stock"),
        ("SAP.DE,SAP,LSE,Tech,listed\n", "exchange 'LSE'"),
        ("SAP.DE,SAP,XETRA,Tech,gone\n", "status must be listed or delisted"),
        ("SAP.DE,SAP,XETRA,Tech,listed\nSAP.DE,SAP,XETRA,Tech,listed\n", "more than once: SAP.DE"),
    ],
)
def test_bad_rows_are_rejected_with_the_reason(tmp_path: Path, body: str, message: str) -> None:
    with pytest.raises(ValueError, match=message):
        load_basket_csv("xetra", _write_csv(tmp_path, body))


def test_paris_csv_without_ftt_column_is_rejected(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="missing column"):
        load_basket_csv("paris", _write_csv(tmp_path, "MC.PA,LVMH,EPA,Luxury,listed\n"))


def _instrument(conn: psycopg.Connection, symbol: str) -> tuple[object, ...] | None:
    return conn.execute(
        "SELECT market, currency, price_scale, exchange, kind, status, ftt"
        " FROM instruments WHERE symbol = %s",
        (symbol,),
    ).fetchone()


def _group(conn: psycopg.Connection, code: str) -> set[str]:
    rows = conn.execute("SELECT symbol FROM instrument_groups WHERE code = %s", (code,)).fetchall()
    return {str(row[0]) for row in rows}


@pytest.mark.db
def test_seed_paris_sets_ftt_market_currency_and_index(db_conn: psycopg.Connection) -> None:
    outcome = seed_international(db_conn, market="paris")
    assert outcome.detail["stocks"] == EXPECTED_COUNTS["paris"]
    assert _instrument(db_conn, "MC.PA") == ("paris", "EUR", 2, "EPA", "stock", "listed", True)
    assert _instrument(db_conn, "AIR.PA") == ("paris", "EUR", 2, "EPA", "stock", "listed", False)
    assert _instrument(db_conn, "FCHI.PA") == ("paris", "EUR", 2, "INDEX", "index", "listed", False)
    assert "FCHI.PA" not in _group(db_conn, "PARIS_UNIVERSE")


@pytest.mark.db
def test_seed_tse_fills_the_group_and_uses_tenths_of_a_yen(db_conn: psycopg.Connection) -> None:
    seed_market_universe(db_conn, "tse")
    assert len(_group(db_conn, "TSE_UNIVERSE")) == EXPECTED_COUNTS["tse"]
    assert _instrument(db_conn, "7203.T") == ("tse", "JPY", 1, "TSE", "stock", "listed", False)
    assert _instrument(db_conn, "N225.T") == ("tse", "JPY", 1, "INDEX", "index", "listed", False)


@pytest.mark.db
def test_seed_lse_uses_each_symbols_own_currency(db_conn: psycopg.Connection) -> None:
    seed_market_universe(db_conn, "lse")
    rows = db_conn.execute(
        "SELECT symbol, currency FROM instruments"
        " WHERE market = 'lse' AND currency <> 'GBP' ORDER BY symbol"
    ).fetchall()
    assert rows == [("CPG.L", "USD"), ("IHG.L", "USD"), ("MTLN.L", "EUR")]


@pytest.mark.db
def test_seed_stores_the_basket_sector_and_none_for_the_index(db_conn: psycopg.Connection) -> None:
    seed_market_universe(db_conn, "lse")
    rows = db_conn.execute(
        "SELECT symbol, sector FROM instruments WHERE symbol IN ('VOD.L', 'FTSE.L') ORDER BY symbol"
    ).fetchall()
    assert rows == [("FTSE.L", None), ("VOD.L", "Telecommunications Service Providers")]


@pytest.mark.db
def test_delisted_row_leaves_the_group_but_keeps_the_instrument(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    seed_market_universe(
        db_conn,
        "xetra",
        _write_csv(tmp_path, "SAP.DE,SAP,XETRA,Tech,listed\nSIE.DE,Siemens,XETRA,Ind,listed\n"),
    )
    outcome = seed_market_universe(
        db_conn,
        "xetra",
        _write_csv(tmp_path, "SAP.DE,SAP,XETRA,Tech,listed\nSIE.DE,Siemens,XETRA,Ind,delisted\n"),
    )
    assert _group(db_conn, "XETRA_UNIVERSE") == {"SAP.DE"}
    assert outcome.detail["removed_universe"] == 1
    assert _instrument(db_conn, "SIE.DE") == (
        "xetra",
        "EUR",
        2,
        "XETRA",
        "stock",
        "delisted",
        False,
    )


@pytest.mark.db
def test_seed_never_rewrites_a_symbol_of_another_market(db_conn: psycopg.Connection) -> None:
    db_conn.execute(
        "INSERT INTO instruments"
        " (symbol, exchange, name, kind, price_scale, status, market, currency)"
        " VALUES ('SAP.DE', 'HOSE', 'clash', 'stock', 0, 'listed', 'vn', 'VND')"
    )
    seed_market_universe(db_conn, "xetra")
    assert _instrument(db_conn, "SAP.DE") == ("vn", "VND", 0, "HOSE", "stock", "listed", False)


def test_unknown_market_is_rejected() -> None:
    with pytest.raises(ValueError, match="unsupported international market 'kospi'"):
        seed_international(None, market="kospi")  # type: ignore[arg-type]

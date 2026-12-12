from collections.abc import Sequence
from contextlib import nullcontext
from typing import Any

import psycopg
import pytest

from gemtrade_data.cli import EXIT_FAILED, EXIT_SUCCESS, main
from gemtrade_data.realtime.dnse_messages import SESSION_MARKETS
from gemtrade_data.realtime.dnse_stream import MAX_CONNECTIONS, MAX_PAIRS_PER_CONNECTION
from gemtrade_data.realtime.reference_prices import InstrumentMeta
from gemtrade_data.realtime.universe import (
    EXCHANGES,
    ForeignPlan,
    check_budget,
    fit_foreign_to_capacity,
    load_universe,
)

_INSERT_INSTRUMENT_SQL = """
INSERT INTO instruments (symbol, exchange, name, kind, price_scale, status)
VALUES (%s, %s, %s, %s, %s, %s)
"""


def _insert_instruments(
    conn: psycopg.Connection,
    rows: list[tuple[str, str, str, str, int, str]],
) -> None:
    with conn.cursor() as cur:
        cur.executemany(_INSERT_INSTRUMENT_SQL, rows)


@pytest.mark.db
def test_orders_by_priority(db_conn: psycopg.Connection) -> None:
    _insert_instruments(
        db_conn,
        [
            # Deliberately inserted out of priority and alphabetical order.
            ("UPB", "UPCOM", "UPB", "stock", 0, "listed"),
            ("UPA", "UPCOM", "UPA", "etf", 0, "listed"),
            ("HNB", "HNX", "HNB", "stock", 0, "listed"),
            ("HNA", "HNX", "HNA", "etf", 0, "listed"),
            ("VIC", "HOSE", "VIC", "stock", 0, "listed"),
            ("E1VFVN30", "HOSE", "ETF", "etf", 0, "listed"),
            ("FPT", "HOSE", "FPT", "stock", 0, "listed"),
            ("41I1GD000", "HNX", "VN30F2M", "future", 1, "listed"),
            ("41I1GC000", "HNX", "VN30F1M", "future", 1, "listed"),
            ("VNINDEX", "INDEX", "VN-Index", "index", 2, "listed"),
            ("HNXINDEX", "INDEX", "HNX-Index", "index", 2, "listed"),
        ],
    )

    symbols = load_universe(db_conn, EXCHANGES)

    assert symbols == [
        "HNXINDEX",
        "VNINDEX",
        "41I1GC000",
        "41I1GD000",
        "E1VFVN30",
        "FPT",
        "VIC",
        "HNA",
        "HNB",
        "UPA",
        "UPB",
    ]


@pytest.mark.db
def test_excludes_warrants_and_delisted(db_conn: psycopg.Connection) -> None:
    _insert_instruments(
        db_conn,
        [
            ("VNINDEX", "INDEX", "VN-Index", "index", 2, "listed"),
            ("OLDIDX", "INDEX", "Old Index", "index", 2, "delisted"),
            ("41I1GC000", "HNX", "VN30F1M", "future", 1, "listed"),
            ("41I1GB000", "HNX", "Expired Fut", "future", 1, "expired"),
            ("GB05F2612", "HNX", "Bond Fut", "future", 1, "listed"),
            ("FPT", "HOSE", "FPT", "stock", 0, "listed"),
            ("DELISTED1", "HOSE", "Delisted", "stock", 0, "delisted"),
            ("SUSP1", "HNX", "Suspended", "stock", 0, "suspended"),
            ("EXP1", "UPCOM", "Expired", "stock", 0, "expired"),
            ("CFPT2601", "HOSE", "CW FPT", "cw", 0, "listed"),
        ],
    )

    symbols = load_universe(db_conn, EXCHANGES)

    assert symbols == ["VNINDEX", "41I1GC000", "FPT"]


@pytest.mark.db
def test_excludes_unknown_listed_index(db_conn: psycopg.Connection) -> None:
    _insert_instruments(
        db_conn,
        [
            ("VNINDEX", "INDEX", "VN-Index", "index", 2, "listed"),
            ("VN30", "INDEX", "VN30", "index", 2, "listed"),
            ("HNXINDEX", "INDEX", "HNX-Index", "index", 2, "listed"),
            ("UPCOMINDEX", "INDEX", "UPCoM-Index", "index", 2, "listed"),
            ("VN100", "INDEX", "VN100", "index", 2, "listed"),
            ("FPT", "HOSE", "FPT", "stock", 0, "listed"),
        ],
    )

    symbols = load_universe(db_conn, ["HOSE"])

    assert symbols == ["HNXINDEX", "UPCOMINDEX", "VN30", "VNINDEX", "FPT"]
    assert "VN100" not in symbols


@pytest.mark.db
def test_hose_only_has_no_hnx_stock(db_conn: psycopg.Connection) -> None:
    _insert_instruments(
        db_conn,
        [
            ("VNINDEX", "INDEX", "VN-Index", "index", 2, "listed"),
            ("41I1GC000", "HNX", "VN30F1M", "future", 1, "listed"),
            ("FPT", "HOSE", "FPT", "stock", 0, "listed"),
            ("E1VFVN30", "HOSE", "ETF", "etf", 0, "listed"),
            ("SHS", "HNX", "SHS", "stock", 0, "listed"),
            ("ACV", "UPCOM", "ACV", "stock", 0, "listed"),
        ],
    )

    symbols = load_universe(db_conn, ["HOSE"])

    assert symbols == ["VNINDEX", "41I1GC000", "E1VFVN30", "FPT"]


def test_rejects_unknown_exchange() -> None:
    dummy_conn: Any = object()
    with pytest.raises(ValueError, match="NYSE"):
        load_universe(dummy_conn, ["HOSE", "NYSE"])
    with pytest.raises(ValueError, match=r"empty|exchange"):
        load_universe(dummy_conn, [])
    with pytest.raises(ValueError):
        load_universe(dummy_conn, [""])


def test_budget_boundary() -> None:
    session_channels = len(SESSION_MARKETS)
    assert session_channels == 4
    assert MAX_PAIRS_PER_CONNECTION == 200
    assert MAX_CONNECTIONS == 10

    at_limit = [f"SYM{idx:04d}" for idx in range(1996)]
    assert (
        check_budget(
            at_limit,
            max_pairs=MAX_PAIRS_PER_CONNECTION,
            max_connections=MAX_CONNECTIONS,
            session_channels=session_channels,
        )
        == 10
    )

    over_limit = [*at_limit, "SYM1996"]
    with pytest.raises(ValueError, match=r"2001.*2000"):
        check_budget(
            over_limit,
            max_pairs=MAX_PAIRS_PER_CONNECTION,
            max_connections=MAX_CONNECTIONS,
            session_channels=session_channels,
        )

    assert (
        check_budget(
            [],
            max_pairs=MAX_PAIRS_PER_CONNECTION,
            max_connections=MAX_CONNECTIONS,
            session_channels=0,
        )
        == 0
    )
    assert (
        check_budget(
            [f"S{idx}" for idx in range(197)],
            max_pairs=MAX_PAIRS_PER_CONNECTION,
            max_connections=MAX_CONNECTIONS,
            session_channels=session_channels,
        )
        == 2
    )


def test_stdout_is_only_the_list(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgres://unused")
    monkeypatch.setattr("gemtrade_data.cli.connect", lambda _settings: nullcontext(object()))

    def fake_load(_conn: object, exchanges: Sequence[str]) -> list[str]:
        assert list(exchanges) == ["HOSE", "HNX", "UPCOM"]
        return ["VNINDEX", "41I1GC000", "FPT"]

    monkeypatch.setattr("gemtrade_data.cli.load_universe", fake_load)
    monkeypatch.setattr(
        "gemtrade_data.cli.load_instruments",
        lambda _: {"FPT": InstrumentMeta("FPT", "stock", "HOSE", 0)},
    )

    rc = main(["universe"])

    captured = capsys.readouterr()
    assert rc == EXIT_SUCCESS
    assert captured.out == "VN30F1M,VN30F2M,VNINDEX,41I1GC000,FPT\n"
    assert captured.err == "3 symbols, 1 connections\n"


def test_cli_counts_foreign_stock_pairs_and_excludes_etfs(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgres://unused")
    monkeypatch.setattr("gemtrade_data.cli.connect", lambda _: nullcontext(object()))
    symbols = [f"S{i:03d}" for i in range(99)]
    instruments = {sym: InstrumentMeta(sym, "stock", "HOSE", 0) for sym in symbols}
    monkeypatch.setattr("gemtrade_data.cli.load_universe", lambda *_: symbols)
    monkeypatch.setattr("gemtrade_data.cli.load_instruments", lambda _: instruments)
    assert main(["universe"]) == EXIT_SUCCESS
    assert capsys.readouterr().err == "99 symbols, 2 connections\n"
    assert main(["universe", "--foreign-exchanges", ""]) == EXIT_SUCCESS
    assert capsys.readouterr().err == "99 symbols, 1 connections\n"
    for sym in symbols[:2]:
        instruments[sym] = InstrumentMeta(sym, "etf", "HOSE", 0)
    assert main(["universe"]) == EXIT_SUCCESS
    assert capsys.readouterr().err == "99 symbols, 1 connections\n"


def test_foreign_overflow_moves_to_the_poller_instead_of_blocking_ingest() -> None:
    hose = tuple(f"H{i}" for i in range(8))
    plan = ForeignPlan(hose, {"N1": "HNX"})
    fitted = fit_foreign_to_capacity(plan, used_pairs=15, capacity=20)
    assert fitted.stream == hose[:5]
    assert dict(fitted.poll) == {"N1": "HNX", "H5": "HOSE", "H6": "HOSE", "H7": "HOSE"}
    assert fit_foreign_to_capacity(plan, used_pairs=12, capacity=20) == plan


def test_cli_universe_starts_when_new_hose_listings_overflow_foreign_pairs(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgres://unused")
    monkeypatch.setattr("gemtrade_data.cli.connect", lambda _: nullcontext(object()))
    monkeypatch.setattr("gemtrade_data.cli.MAX_CONNECTIONS", 1)
    symbols = [f"S{i:03d}" for i in range(150)]
    instruments = {sym: InstrumentMeta(sym, "stock", "HOSE", 0) for sym in symbols}
    monkeypatch.setattr("gemtrade_data.cli.load_universe", lambda *_: symbols)
    monkeypatch.setattr("gemtrade_data.cli.load_instruments", lambda _: instruments)
    assert main(["universe"]) == EXIT_SUCCESS
    assert capsys.readouterr().err.endswith("150 symbols, 1 connections\n")


def test_cli_exits_nonzero_on_budget_exceeded(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgres://unused")
    monkeypatch.setattr("gemtrade_data.cli.connect", lambda _settings: nullcontext(object()))
    monkeypatch.setattr(
        "gemtrade_data.cli.load_universe",
        lambda _conn, _exchanges: [f"SYM{idx:04d}" for idx in range(1997)],
    )
    monkeypatch.setattr("gemtrade_data.cli.load_instruments", lambda _: {})

    rc = main(["universe"])

    captured = capsys.readouterr()
    assert rc == EXIT_FAILED
    assert captured.out == ""
    assert "2001" in captured.err


def test_cli_exits_nonzero_on_unknown_exchange(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgres://unused")

    rc = main(["universe", "--exchanges", "HOSE,NYSE"])

    captured = capsys.readouterr()
    assert rc == EXIT_FAILED
    assert captured.out == ""
    assert "NYSE" in captured.err

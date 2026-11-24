import datetime
import os
from collections.abc import Mapping

import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL

from gemtrade_data.adapters.base import SourceSymbolError, SourceUnavailable
from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.jobs.seed_reference import (
    DnseSecurityDefinitions,
    ReferenceRow,
    reference_from_secdef,
    seed_reference,
)
from gemtrade_data.realtime.dnse_budget import RequestBudget
from gemtrade_data.realtime.reference_prices import InstrumentMeta

TODAY = datetime.date(2026, 11, 25)
# Real secdef rows seen 2026-11-23 (docs/superpowers/notes/p2-dnse-stream.md).
FPT_SECDEF = {"symbol": "FPT", "basicPrice": 46.85, "ceilingPrice": 50.1, "floorPrice": 43.6}
CW_SECDEF = {"symbol": "CVPB2630", "basicPrice": 0.34, "ceilingPrice": 0.92, "floorPrice": 0.01}
FUTURE_SECDEF = {
    "symbol": "41I1GC000",
    "basicPrice": 1789.3,
    "ceilingPrice": 1914.5,
    "floorPrice": 1664.1,
}


def test_stock_secdef_is_scaled_from_thousands_of_vnd() -> None:
    row = reference_from_secdef(FPT_SECDEF, InstrumentMeta("FPT", "stock", "HOSE", 0))
    assert row == ReferenceRow("FPT", ref=46850, ceil=50100, floor=43600)


def test_cw_secdef_keeps_its_own_band() -> None:
    row = reference_from_secdef(CW_SECDEF, InstrumentMeta("CVPB2630", "cw", "HOSE", 0))
    assert row == ReferenceRow("CVPB2630", ref=340, ceil=920, floor=10)


def test_future_secdef_uses_points_at_scale_one() -> None:
    meta = InstrumentMeta("41I1GC000", "future", "HNX", 1)
    assert reference_from_secdef(FUTURE_SECDEF, meta) == ReferenceRow(
        "41I1GC000", ref=17893, ceil=19145, floor=16641
    )


@pytest.mark.parametrize(
    "broken",
    [
        {**FPT_SECDEF, "basicPrice": 0},
        {**FPT_SECDEF, "basicPrice": None},
        {**FPT_SECDEF, "ceilingPrice": 40.0},  # ceiling below reference
        {**FPT_SECDEF, "floorPrice": "x"},
    ],
)
def test_unusable_secdef_gives_no_row(broken: Mapping[str, object]) -> None:
    assert reference_from_secdef(broken, InstrumentMeta("FPT", "stock", "HOSE", 0)) is None


class FakeSecdefs:
    def __init__(self, rows: Mapping[str, Mapping[str, object] | Exception]) -> None:
        self._rows = rows
        self.calls: list[str] = []

    def fetch(self, symbol: str) -> Mapping[str, object] | None:
        self.calls.append(symbol)
        row = self._rows.get(symbol)
        if isinstance(row, Exception):
            raise row
        return row


def _instruments(conn: psycopg.Connection) -> None:
    upsert_instruments(
        conn,
        [
            InstrumentInfo("FPT", "HOSE", "FPT", "stock", 0),
            InstrumentInfo("CVPB2630", "HOSE", "CW VPB", "cw", 0),
            InstrumentInfo("41I1GC000", "HNX", "VN30F1M", "future", 1),
            InstrumentInfo("E1VFVN30", "HOSE", "ETF", "etf", 0),
            InstrumentInfo("VNINDEX", "INDEX", "VN-Index", "index", 2),
            InstrumentInfo("OLD", "HOSE", "Delisted", "stock", 0),
        ],
    )
    conn.execute("UPDATE instruments SET status = 'delisted' WHERE symbol = 'OLD'")
    conn.commit()


def _stored(conn: psycopg.Connection) -> dict[str, tuple[int, int, int]]:
    rows = conn.execute(
        "SELECT symbol, ref, ceil, floor FROM reference_prices WHERE trading_date = %s", (TODAY,)
    ).fetchall()
    return {row[0]: (row[1], row[2], row[3]) for row in rows}


@pytest.mark.db
def test_seed_fills_listed_tradables_futures_and_cw_first(db_conn: psycopg.Connection) -> None:
    _instruments(db_conn)
    source = FakeSecdefs(
        {
            "FPT": FPT_SECDEF,
            "CVPB2630": CW_SECDEF,
            "41I1GC000": FUTURE_SECDEF,
            "E1VFVN30": SourceSymbolError("invalid symbol"),
        }
    )
    outcome = seed_reference(db_conn, source, trading_date=TODAY)
    assert source.calls == ["41I1GC000", "CVPB2630", "E1VFVN30", "FPT"]
    assert _stored(db_conn) == {
        "41I1GC000": (17893, 19145, 16641),
        "CVPB2630": (340, 920, 10),
        "FPT": (46850, 50100, 43600),
    }
    assert outcome.status == "partial"
    assert outcome.rows == 3
    assert outcome.detail["requests"] == 4
    assert outcome.detail["failed"] == ["E1VFVN30"]


@pytest.mark.db
def test_seed_skips_symbols_already_seeded_for_the_day(db_conn: psycopg.Connection) -> None:
    _instruments(db_conn)
    seed_reference(db_conn, FakeSecdefs({"FPT": FPT_SECDEF}), trading_date=TODAY, symbols=["FPT"])
    source = FakeSecdefs({"FPT": FPT_SECDEF, "CVPB2630": CW_SECDEF})
    outcome = seed_reference(db_conn, source, trading_date=TODAY, symbols=["FPT", "CVPB2630"])
    assert source.calls == ["CVPB2630"]
    assert outcome.status == "success"


@pytest.mark.db
def test_seed_stops_on_an_unavailable_source_and_keeps_what_it_wrote(
    db_conn: psycopg.Connection,
) -> None:
    _instruments(db_conn)
    source = FakeSecdefs({"41I1GC000": FUTURE_SECDEF, "CVPB2630": SourceUnavailable("HTTP 429")})
    outcome = seed_reference(db_conn, source, trading_date=TODAY, retry_sleep=lambda _s: None)
    assert list(_stored(db_conn)) == ["41I1GC000"]
    assert outcome.status == "partial"
    assert source.calls == ["41I1GC000", *["CVPB2630"] * 3]


class StepClock:
    def __init__(self, start: datetime.datetime) -> None:
        self.at = start

    def now(self) -> datetime.datetime:
        return self.at

    def trading_date(self) -> datetime.date:
        return self.at.date()


class ListClient:
    def __init__(self) -> None:
        self.paths: list[str] = []

    def get_list(self, path: str, params: Mapping[str, str | int]) -> list[dict[str, object]]:
        self.paths.append(path)
        return [dict(FPT_SECDEF)]


def test_secdef_waits_for_the_next_hour_when_the_hourly_budget_is_spent() -> None:
    # 06:59:30 VN
    clock = StepClock(datetime.datetime(2026, 11, 24, 23, 59, 30, tzinfo=datetime.UTC))
    waits: list[float] = []

    def sleep(seconds: float) -> None:
        waits.append(seconds)
        clock.at += datetime.timedelta(seconds=seconds)

    budget = RequestBudget("secdef", hourly_limit=1, daily_limit=None, clock=clock)
    client = ListClient()
    secdefs = DnseSecurityDefinitions(client, budget=budget, clock=clock, sleep=sleep)
    assert secdefs.fetch("FPT") == FPT_SECDEF
    assert secdefs.fetch("FPT") == FPT_SECDEF
    assert waits == [30.0]
    assert client.paths == ["/price/FPT/secdef", "/price/FPT/secdef"]


class FlakySecdefs(FakeSecdefs):
    """Fails `failures` times per symbol with SourceUnavailable before answering."""

    def __init__(self, rows: Mapping[str, Mapping[str, object]], failures: int) -> None:
        super().__init__(rows)
        self._left = dict.fromkeys(rows, failures)

    def fetch(self, symbol: str) -> Mapping[str, object] | None:
        self.calls.append(symbol)
        if self._left.get(symbol, 0) > 0:
            self._left[symbol] -= 1
            raise SourceUnavailable("HTTP 503")
        return self._rows.get(symbol)  # type: ignore[return-value]


@pytest.mark.db
def test_unavailable_secdef_is_retried_with_backoff(db_conn: psycopg.Connection) -> None:
    _instruments(db_conn)
    waits: list[float] = []
    source = FlakySecdefs({"FPT": FPT_SECDEF}, failures=2)
    outcome = seed_reference(
        db_conn, source, trading_date=TODAY, symbols=["FPT"], retry_sleep=waits.append
    )
    assert source.calls == ["FPT", "FPT", "FPT"]
    assert waits == [2.0, 4.0]
    assert outcome.status == "success"
    assert list(_stored(db_conn)) == ["FPT"]


@pytest.mark.db
def test_three_unavailable_answers_stop_the_run(db_conn: psycopg.Connection) -> None:
    _instruments(db_conn)
    source = FlakySecdefs({"FPT": FPT_SECDEF}, failures=3)
    outcome = seed_reference(
        db_conn, source, trading_date=TODAY, symbols=["FPT"], retry_sleep=lambda _s: None
    )
    assert source.calls == ["FPT"] * 3
    assert outcome.status == "failed"


@pytest.mark.db
def test_each_row_is_committed_before_the_next_request(db_conn: psycopg.Connection) -> None:
    """The next request may sleep up to an hour for the quota: earlier rows must be visible."""
    _instruments(db_conn)
    url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    seen_before_fetch: list[int] = []

    class Watching(FakeSecdefs):
        def fetch(self, symbol: str) -> Mapping[str, object] | None:
            with psycopg.connect(url) as other:
                row = other.execute("SELECT count(*) FROM reference_prices").fetchone()
                seen_before_fetch.append(int(row[0]) if row else -1)
            return super().fetch(symbol)

    seed_reference(
        db_conn,
        Watching({"41I1GC000": FUTURE_SECDEF, "CVPB2630": CW_SECDEF, "FPT": FPT_SECDEF}),
        trading_date=TODAY,
        symbols=["41I1GC000", "CVPB2630", "FPT"],
    )
    assert seen_before_fetch == [0, 1, 2]

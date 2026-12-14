import contextlib
import datetime
import os
from collections.abc import Iterator, Mapping, Sequence

import psycopg
import pytest
import redis

from gemtrade_data.adapters.base import RawRecord
from gemtrade_data.domain import DailyBar, InstrumentInfo, InstrumentKind

SAFE_DATABASE_NAME = "gemtrade_test"
DEFAULT_TEST_DATABASE_URL = (
    "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable"
)
US_TEST_SYMBOL = "AAPL.US"
DEFAULT_US_CALENDAR_DATE = datetime.date(2030, 1, 2)


def seed_us_symbol(
    conn: psycopg.Connection,
    *,
    trading_date: datetime.date = DEFAULT_US_CALENDAR_DATE,
    is_trading_day: bool = True,
) -> str:
    """Seed AAPL.US (market='us', currency='USD') and one US trading_calendar row."""
    conn.execute(
        """
        INSERT INTO instruments (
          symbol, exchange, name, kind, price_scale, status, market, currency
        )
        VALUES (%s, 'NASDAQ', 'Apple Inc.', 'stock', 2, 'listed', 'us', 'USD')
        ON CONFLICT (symbol) DO UPDATE SET
          exchange = EXCLUDED.exchange,
          name = EXCLUDED.name,
          kind = EXCLUDED.kind,
          price_scale = EXCLUDED.price_scale,
          status = EXCLUDED.status,
          market = EXCLUDED.market,
          currency = EXCLUDED.currency
        """,
        (US_TEST_SYMBOL,),
    )
    conn.execute(
        """
        INSERT INTO trading_calendar (market, date, is_trading_day, source)
        VALUES ('us', %s, %s, 'test')
        ON CONFLICT (market, date) DO UPDATE SET
          is_trading_day = EXCLUDED.is_trading_day,
          source = EXCLUDED.source
        """,
        (trading_date, is_trading_day),
    )
    return US_TEST_SYMBOL


# The continuous aggregates are listed too: their refresh policy can materialize bars a
# committing test left behind, and truncating ohlcv_1m does not clear those.
TRUNCATE_SQL = (
    "TRUNCATE ohlcv_1m, ohlcv_5m, ohlcv_15m, ohlcv_1h, instrument_groups, ohlcv_1d,"
    " ohlcv_1d_raw, adjustment_events, fx_rates,"
    " indicators_daily, cw_details, future_details, reference_prices, instruments,"
    " trading_calendar, job_runs CASCADE"
)


@pytest.fixture
def db_conn() -> Iterator[psycopg.Connection]:
    # Never falls back to DATABASE_URL: run_job commits, so the TRUNCATE below would
    # permanently wipe whatever database it points at.
    url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    try:
        conn = psycopg.connect(url, autocommit=False, connect_timeout=3)
    except psycopg.OperationalError as exc:
        pytest.skip(f"test database unreachable ({exc}); run `pnpm db:test:prepare`")
    try:
        row = conn.execute("SELECT current_database()").fetchone()
        database_name = row[0] if row else None
        if database_name != SAFE_DATABASE_NAME:
            pytest.fail(
                f"refusing to TRUNCATE database {database_name!r}; expected {SAFE_DATABASE_NAME!r}"
            )
        conn.execute(TRUNCATE_SQL)
        _DB_TOUCHED_URLS.add(url)
        yield conn
    finally:
        conn.rollback()
        conn.close()


_DB_TOUCHED_URLS: set[str] = set()


def pytest_sessionfinish(session: pytest.Session, exitstatus: int) -> None:
    """Leave `gemtrade_test` as each test found it: rows a test committed (e.g. `AAPL.US` bars or
    `fx_rates`) would otherwise leak into the TS `test:db` suites that share the database."""
    del session, exitstatus
    for url in _DB_TOUCHED_URLS:
        with psycopg.connect(url, autocommit=False, connect_timeout=3) as conn:
            row = conn.execute("SELECT current_database()").fetchone()
            if row is None or row[0] != SAFE_DATABASE_NAME:
                continue
            conn.execute(TRUNCATE_SQL)
            conn.commit()


class FakeSource:
    """In-memory HistoricalSource; over simple OHLCV dict records."""

    name = "fake"

    def __init__(
        self,
        records: dict[str, list[RawRecord]],
        fail_times: dict[str, int] | None = None,
        instruments: list[InstrumentInfo] | None = None,
        parse_fails: set[str] | None = None,
        fetch_errors: dict[str, Exception] | None = None,
    ) -> None:
        self._records = records
        self._remaining_failures = dict(fail_times or {})
        self._instruments = instruments or []
        self._parse_fails = parse_fails or set()
        self._fetch_errors = fetch_errors or {}
        self.fetch_calls: list[tuple[str, datetime.date, datetime.date]] = []

    def list_instruments(self) -> list[InstrumentInfo]:
        return list(self._instruments)

    def fetch_daily(self, symbol: str, start: datetime.date, end: datetime.date) -> list[RawRecord]:
        self.fetch_calls.append((symbol, start, end))
        if symbol in self._fetch_errors:
            raise self._fetch_errors[symbol]
        if self._remaining_failures.get(symbol, 0) > 0:
            self._remaining_failures[symbol] -= 1
            raise ConnectionError(f"fake outage for {symbol}")
        return list(self._records.get(symbol, []))

    def parse_daily(
        self, symbol: str, kind: InstrumentKind, records: Sequence[RawRecord]
    ) -> list[DailyBar]:
        if symbol in self._parse_fails:
            raise ValueError(f"malformed record for {symbol}")
        return [
            DailyBar(
                symbol=symbol,
                date=datetime.date.fromisoformat(str(record["date"])),
                open=int(str(record["open"])),
                high=int(str(record["high"])),
                low=int(str(record["low"])),
                close=int(str(record["close"])),
                volume=int(str(record["volume"])),
                source=self.name,
            )
            for record in records
        ]


class RangedFakeSource(FakeSource):
    """FakeSource that honours the requested [start, end] window, like DNSE does."""

    def fetch_daily(self, symbol: str, start: datetime.date, end: datetime.date) -> list[RawRecord]:
        records = super().fetch_daily(symbol, start, end)
        return [
            record
            for record in records
            if start <= datetime.date.fromisoformat(str(record["date"])) <= end
        ]

    def set_records(self, symbol: str, records: list[RawRecord]) -> None:
        self._records[symbol] = records


DEFAULT_TEST_VALKEY_URL = "redis://localhost:6380/15"
SAFE_VALKEY_DB = 15
DEFAULT_TEST_VALKEY_US_URL = "redis://localhost:6380/10"
SAFE_VALKEY_US_DB = 10


def handle_valkey_unreachable(exc: Exception, environ: Mapping[str, str]) -> None:
    """Fail instead of skip when CI declares Valkey mandatory, so a dead service is loud."""
    message = f"test valkey unreachable ({exc}); start the `gemtrade` compose stack"
    if environ.get("REQUIRE_VALKEY") == "1":
        pytest.fail(message)
    pytest.skip(message)


def _open_valkey(url: str, expected_db: int) -> redis.Redis:
    client = redis.Redis.from_url(url, decode_responses=True, socket_connect_timeout=3)
    try:
        client.ping()
    except redis.exceptions.RedisError as exc:
        client.close()
        handle_valkey_unreachable(exc, os.environ)
    db = client.connection_pool.connection_kwargs.get("db")
    if db != expected_db:
        client.close()
        pytest.fail(f"refusing to FLUSHDB database {db!r}; expected {expected_db}")
    client.flushdb()
    return client


@pytest.fixture
def valkey() -> Iterator[redis.Redis]:
    url = os.environ.get("TEST_VALKEY_URL", DEFAULT_TEST_VALKEY_URL)
    client = _open_valkey(url, SAFE_VALKEY_DB)
    try:
        yield client
    finally:
        client.close()


@pytest.fixture
def valkey_us() -> Iterator[redis.Redis]:
    """Isolated Valkey db 10 fixture for US market data tests (never touches db 0/13/14/15)."""
    url = os.environ.get("TEST_VALKEY_URL_US", DEFAULT_TEST_VALKEY_US_URL)
    client = _open_valkey(url, SAFE_VALKEY_US_DB)
    try:
        yield client
    finally:
        with contextlib.suppress(redis.exceptions.RedisError):
            client.flushdb()
        client.close()

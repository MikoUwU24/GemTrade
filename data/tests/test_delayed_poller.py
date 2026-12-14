from __future__ import annotations

import asyncio
import json
from collections.abc import Sequence
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import psycopg
import pytest
import redis
from conftest import seed_us_symbol

from gemtrade_data.adapters.base import SourceAuthError, SourceRateLimited, SourceUnavailable
from gemtrade_data.contracts._generated import BarEvent, Quote, Session
from gemtrade_data.international.alpaca_client import AlpacaBar
from gemtrade_data.international.delayed_poller import (
    BARS_15M_STREAM,
    DelayedBarBus,
    backfill_delayed_session,
    bar15_channel,
    floor_15,
    poll_delayed,
)
from gemtrade_data.international.freshness import Freshness, SessionWindow
from gemtrade_data.international.us_bars_repo import DelayedBarRow, SessionBarSummary, UsBarsRepo
from gemtrade_data.jobs.calendar_markets import MarketCalendarRow, upsert_market_calendar
from gemtrade_data.marketdata.bus import BusFullError

ET = ZoneInfo("America/New_York")
TRADING_DAY = datetime(2030, 1, 2, tzinfo=UTC).date()
OPENS_AT = datetime(2030, 1, 2, 9, 30, tzinfo=ET).astimezone(UTC)
CLOSES_AT = datetime(2030, 1, 2, 16, 0, tzinfo=ET).astimezone(UTC)


class _RecordingClient:
    def __init__(self, responses: dict[str, list[AlpacaBar]] | Exception) -> None:
        self._responses = responses
        self.calls: list[tuple[list[str], str, datetime, datetime, str]] = []

    async def bars(
        self,
        symbols: Sequence[str],
        timeframe: str,
        start: datetime,
        end: datetime,
        feed: str = "sip",
    ) -> dict[str, list[AlpacaBar]]:
        self.calls.append((list(symbols), timeframe, start, end, feed))
        if isinstance(self._responses, Exception):
            raise self._responses
        return {sym: list(self._responses.get(sym, [])) for sym in symbols}


def _seed_day_and_symbols(db_conn: psycopg.Connection, *extra_symbols: str) -> None:
    seed_us_symbol(db_conn, trading_date=TRADING_DAY, is_trading_day=True)
    for sym in extra_symbols:
        db_conn.execute(
            """
            INSERT INTO instruments (
              symbol, exchange, name, kind, price_scale, status, market, currency
            )
            VALUES (%s, 'NYSE', %s, 'stock', 2, 'listed', 'us', 'USD')
            ON CONFLICT (symbol) DO NOTHING
            """,
            (sym, sym),
        )
    upsert_market_calendar(
        db_conn,
        [MarketCalendarRow("us", TRADING_DAY, True, OPENS_AT, CLOSES_AT, "test")],
    )


def test_floor_15_rounds_down_to_15m_boundary() -> None:
    assert floor_15(datetime(2030, 1, 2, 15, 29, 59, tzinfo=ET)) == datetime(
        2030, 1, 2, 15, 15, tzinfo=ET
    ).astimezone(UTC)
    assert floor_15(datetime(2030, 1, 2, 15, 30, 0, tzinfo=ET)) == datetime(
        2030, 1, 2, 15, 30, tzinfo=ET
    ).astimezone(UTC)


def test_delayed_bus_translates_oom_to_bus_full_error() -> None:
    class _FullPipe:
        def xadd(self, *args: object, **kwargs: object) -> _FullPipe:
            return self

        def publish(self, *args: object, **kwargs: object) -> _FullPipe:
            return self

        def hset(self, *args: object, **kwargs: object) -> _FullPipe:
            return self

        def execute(self) -> list[object]:
            raise redis.ResponseError("OOM command not allowed when used memory > 'maxmemory'.")

    class _FullRedis:
        def pipeline(self, transaction: bool = True) -> _FullPipe:
            del transaction
            return _FullPipe()

    bus = DelayedBarBus(_FullRedis())  # type: ignore[arg-type]
    bar = DelayedBarRow("AAPL.US", OPENS_AT, 10000, 10100, 9900, 10050, 500)
    summary = SessionBarSummary("AAPL.US", 10000, 10100, 9900, 10050, 500, OPENS_AT)
    with pytest.raises(BusFullError, match=BARS_15M_STREAM):
        bus.publish_updates([bar], {"AAPL.US": summary})


@pytest.mark.db
@pytest.mark.redis
def test_poll_delayed_rf6_at_1544_et_never_stores_1530_bar(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    _seed_day_and_symbols(db_conn)
    repo = UsBarsRepo(db_conn)
    freshness = Freshness(valkey_us, conn=db_conn)

    bar_1445 = AlpacaBar(datetime(2030, 1, 2, 14, 45, tzinfo=ET), 33800, 33950, 33750, 33900, 1000)
    bar_1500 = AlpacaBar(datetime(2030, 1, 2, 15, 0, tzinfo=ET), 33900, 34100, 33880, 34050, 1500)
    bar_1515 = AlpacaBar(datetime(2030, 1, 2, 15, 15, tzinfo=ET), 34050, 34200, 34000, 34150, 1200)
    bar_1530 = AlpacaBar(datetime(2030, 1, 2, 15, 30, tzinfo=ET), 34150, 34300, 34100, 34280, 900)

    client = _RecordingClient({"AAPL.US": [bar_1445, bar_1500, bar_1515, bar_1530]})
    pubsub = valkey_us.pubsub()
    pubsub.subscribe(bar15_channel("AAPL.US"))
    pubsub.get_message(timeout=2)

    outcome = asyncio.run(
        poll_delayed(
            datetime(2030, 1, 2, 15, 44, tzinfo=ET),
            client=client,
            repo=repo,
            freshness=freshness,
            bus=valkey_us,
            symbols=["AAPL.US"],
        )
    )

    assert outcome.status == "success"
    assert outcome.bars_written == 2
    assert outcome.market_status == "open"
    assert client.calls[0][2] == OPENS_AT
    assert client.calls[0][3] == datetime(2030, 1, 2, 15, 15, tzinfo=ET).astimezone(UTC)

    stored = db_conn.execute(
        "SELECT ts, close FROM ohlcv_15m_delayed WHERE symbol = 'AAPL.US' ORDER BY ts"
    ).fetchall()
    assert [row[0] for row in stored] == [
        bar_1445.ts.astimezone(UTC),
        bar_1500.ts.astimezone(UTC),
    ]
    assert all(row[0] < bar_1530.ts.astimezone(UTC) for row in stored)

    entries = valkey_us.xrange(BARS_15M_STREAM)
    assert len(entries) == 2
    assert entries[1][1] == {
        "v": "1",
        "sym": "AAPL.US",
        "b": json.dumps([int(bar_1500.ts.timestamp() * 1000), 33900, 34100, 33880, 34050, 1500]),
        "closed": "true",
    }

    pub_msgs: list[BarEvent] = []
    for _ in range(2):
        msg = pubsub.get_message(timeout=2)
        assert msg is not None
        pub_msgs.append(BarEvent.model_validate_json(msg["data"]))
    pubsub.close()
    assert [m.b[0].root for m in pub_msgs] == [
        int(bar_1445.ts.timestamp() * 1000),
        int(bar_1500.ts.timestamp() * 1000),
    ]
    assert all(m.closed is True for m in pub_msgs)

    quote_raw = valkey_us.hget("quote:AAPL.US", "json")
    assert quote_raw is not None
    quote = Quote.model_validate_json(quote_raw)
    assert quote.px == 34050
    assert quote.open == 33800
    assert quote.high == 34100
    assert quote.low == 33750
    assert quote.vol == 2500
    assert quote.session == Session.CONT

    assert db_conn.execute(
        "SELECT close, ts FROM latest_prices WHERE symbol = 'AAPL.US'"
    ).fetchone() == (34050, bar_1500.ts.astimezone(UTC))

    assert valkey_us.hgetall("fresh:AAPL.US") == {
        "class": "delayed",
        "asOf": "2030-01-02T20:15:00Z",
    }
    assert valkey_us.get("market:us:status") == "open"


@pytest.mark.db
@pytest.mark.redis
def test_poll_delayed_1545_et_allows_1515_bar_still_blocks_1530(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    _seed_day_and_symbols(db_conn)
    bar_1515 = AlpacaBar(datetime(2030, 1, 2, 15, 15, tzinfo=ET), 34050, 34200, 34000, 34150, 1200)
    bar_1530 = AlpacaBar(datetime(2030, 1, 2, 15, 30, tzinfo=ET), 34150, 34300, 34100, 34280, 900)
    client = _RecordingClient({"AAPL.US": [bar_1515, bar_1530]})

    outcome = asyncio.run(
        poll_delayed(
            datetime(2030, 1, 2, 15, 45, tzinfo=ET),
            client=client,
            repo=UsBarsRepo(db_conn),
            freshness=Freshness(valkey_us, conn=db_conn),
            bus=valkey_us,
            symbols=["AAPL.US"],
        )
    )

    assert outcome.bars_written == 1
    stored = db_conn.execute(
        "SELECT ts FROM ohlcv_15m_delayed WHERE symbol = 'AAPL.US' ORDER BY ts"
    ).fetchall()
    assert stored == [(bar_1515.ts.astimezone(UTC),)]


@pytest.mark.db
@pytest.mark.redis
def test_poll_delayed_after_close_stores_last_two_bars_never_past_close(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    """C1 (BR-175, BR-187): the 15:30 and 15:45 bars are stored live by the post-close polls."""
    _seed_day_and_symbols(db_conn)
    bar_1515 = AlpacaBar(datetime(2030, 1, 2, 15, 15, tzinfo=ET), 34050, 34200, 34000, 34150, 1200)
    bar_1530 = AlpacaBar(datetime(2030, 1, 2, 15, 30, tzinfo=ET), 34150, 34300, 34100, 34280, 900)
    bar_1545 = AlpacaBar(datetime(2030, 1, 2, 15, 45, tzinfo=ET), 34280, 34400, 34200, 34350, 800)
    after_hours_1600 = AlpacaBar(
        datetime(2030, 1, 2, 16, 0, tzinfo=ET), 34350, 34360, 34300, 34310, 50
    )
    client = _RecordingClient({"AAPL.US": [bar_1515, bar_1530, bar_1545, after_hours_1600]})
    repo = UsBarsRepo(db_conn)
    freshness = Freshness(valkey_us, conn=db_conn)

    def poll_at(minute_after_close: int) -> str:
        outcome = asyncio.run(
            poll_delayed(
                datetime(2030, 1, 2, 16, minute_after_close, tzinfo=ET),
                client=client,
                repo=repo,
                freshness=freshness,
                bus=valkey_us,
                symbols=["AAPL.US"],
            )
        )
        return outcome.status

    assert poll_at(1) == "success"
    assert poll_at(16) == "success"
    assert poll_at(31) == "closed"

    stored = db_conn.execute(
        "SELECT ts FROM ohlcv_15m_delayed WHERE symbol = 'AAPL.US' ORDER BY ts"
    ).fetchall()
    assert [row[0] for row in stored] == [
        bar_1515.ts.astimezone(UTC),
        bar_1530.ts.astimezone(UTC),
        bar_1545.ts.astimezone(UTC),
    ]
    assert len(valkey_us.xrange(BARS_15M_STREAM)) == 3
    assert client.calls[-1][3] == CLOSES_AT
    assert valkey_us.hget("fresh:AAPL.US", "asOf") == "2030-01-02T21:00:00Z"


@pytest.mark.db
@pytest.mark.redis
def test_poll_delayed_after_early_close_uses_calendar_close(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    """2026-11-27 closes at 13:00 ET: the 12:45 bar arrives at 13:16 ET, nothing after 13:00."""
    early_day = datetime(2026, 11, 27, tzinfo=UTC).date()
    early_open = datetime(2026, 11, 27, 9, 30, tzinfo=ET).astimezone(UTC)
    early_close = datetime(2026, 11, 27, 13, 0, tzinfo=ET).astimezone(UTC)
    seed_us_symbol(db_conn, trading_date=early_day, is_trading_day=True)
    upsert_market_calendar(
        db_conn,
        [MarketCalendarRow("us", early_day, True, early_open, early_close, "test")],
    )
    bar_1245 = AlpacaBar(datetime(2026, 11, 27, 12, 45, tzinfo=ET), 20000, 20100, 19900, 20050, 700)
    bar_1300 = AlpacaBar(datetime(2026, 11, 27, 13, 0, tzinfo=ET), 20050, 20060, 20000, 20010, 30)
    client = _RecordingClient({"AAPL.US": [bar_1245, bar_1300]})

    outcome = asyncio.run(
        poll_delayed(
            datetime(2026, 11, 27, 13, 16, tzinfo=ET),
            client=client,
            repo=UsBarsRepo(db_conn),
            freshness=Freshness(valkey_us, conn=db_conn),
            bus=valkey_us,
            symbols=["AAPL.US"],
        )
    )

    assert outcome.status == "success"
    stored = db_conn.execute(
        "SELECT ts FROM ohlcv_15m_delayed WHERE symbol = 'AAPL.US' ORDER BY ts"
    ).fetchall()
    assert stored == [(bar_1245.ts.astimezone(UTC),)]
    assert client.calls[0][3] == early_close


@pytest.mark.db
@pytest.mark.redis
def test_poll_delayed_idempotent_and_resumes_from_last_bar_on_restart(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    _seed_day_and_symbols(db_conn, "BRK.B.US")
    bar_1500 = AlpacaBar(datetime(2030, 1, 2, 15, 0, tzinfo=ET), 33900, 34100, 33880, 34050, 1500)
    client1 = _RecordingClient({"AAPL.US": [bar_1500]})

    first = asyncio.run(
        poll_delayed(
            datetime(2030, 1, 2, 15, 44, tzinfo=ET),
            client=client1,
            repo=UsBarsRepo(db_conn),
            freshness=Freshness(valkey_us, conn=db_conn),
            bus=valkey_us,
            symbols=["AAPL.US"],
        )
    )
    assert first.bars_written == 1
    assert valkey_us.xlen(BARS_15M_STREAM) == 1

    # Second run with a new repo instance (simulating restart) and same response:
    # AAPL.US starts from its last stored bar; BRK.B.US (no stored bar) starts from session open.
    client2 = _RecordingClient({"AAPL.US": [bar_1500], "BRK.B.US": []})
    pubsub = valkey_us.pubsub()
    pubsub.subscribe(bar15_channel("AAPL.US"))
    pubsub.get_message(timeout=2)

    second = asyncio.run(
        poll_delayed(
            datetime(2030, 1, 2, 15, 44, tzinfo=ET),
            client=client2,
            repo=UsBarsRepo(db_conn),
            freshness=Freshness(valkey_us, conn=db_conn),
            bus=valkey_us,
            symbols=["AAPL.US", "BRK.B.US"],
        )
    )
    extra_msg = pubsub.get_message(timeout=0.05)
    pubsub.close()

    assert second.status == "success"
    assert second.bars_written == 0
    assert valkey_us.xlen(BARS_15M_STREAM) == 1
    assert extra_msg is None
    assert db_conn.execute("SELECT count(*) FROM ohlcv_15m_delayed").fetchone() == (1,)

    starts_by_sym = {syms[0]: start for syms, _, start, _, _ in client2.calls}
    assert starts_by_sym["AAPL.US"] == bar_1500.ts.astimezone(UTC)
    assert starts_by_sym["BRK.B.US"] == OPENS_AT


@pytest.mark.db
@pytest.mark.redis
def test_poll_delayed_first_poll_of_day_stores_no_extended_hours_bar(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    """B3 (BR-174, BR-175): last stored bar is yesterday's 15:45 ET; SIP also returns yesterday's
    after-hours and today's pre-market bars. Only `[opens_at, closes_at)` bars are stored."""
    _seed_day_and_symbols(db_conn)
    yesterday_1545 = datetime(2030, 1, 1, 15, 45, tzinfo=ET).astimezone(UTC)
    db_conn.execute(
        "INSERT INTO ohlcv_15m_delayed (symbol, ts, open, high, low, close, volume)"
        " VALUES ('AAPL.US', %s, 33000, 33100, 32900, 33050, 700)",
        (yesterday_1545,),
    )
    after_hours = AlpacaBar(datetime(2030, 1, 1, 16, 0, tzinfo=ET), 33050, 33060, 33000, 33010, 40)
    pre_market_0800 = AlpacaBar(
        datetime(2030, 1, 2, 8, 0, tzinfo=ET), 33500, 33600, 33400, 33550, 30
    )
    pre_market_0915 = AlpacaBar(
        datetime(2030, 1, 2, 9, 15, tzinfo=ET), 33550, 33700, 33500, 33650, 60
    )
    regular_0930 = AlpacaBar(
        datetime(2030, 1, 2, 9, 30, tzinfo=ET), 33650, 33800, 33600, 33750, 900
    )
    client = _RecordingClient(
        {"AAPL.US": [after_hours, pre_market_0800, pre_market_0915, regular_0930]}
    )

    outcome = asyncio.run(
        poll_delayed(
            datetime(2030, 1, 2, 10, 1, tzinfo=ET),
            client=client,
            repo=UsBarsRepo(db_conn),
            freshness=Freshness(valkey_us, conn=db_conn),
            bus=valkey_us,
            symbols=["AAPL.US"],
        )
    )

    assert outcome.status == "success"
    assert client.calls[0][2] == OPENS_AT
    stored = db_conn.execute(
        "SELECT ts FROM ohlcv_15m_delayed WHERE symbol = 'AAPL.US' ORDER BY ts"
    ).fetchall()
    assert [row[0] for row in stored] == [yesterday_1545, regular_0930.ts.astimezone(UTC)]
    published = [json.loads(fields["b"])[0] for _, fields in valkey_us.xrange(BARS_15M_STREAM)]
    assert published == [int(regular_0930.ts.timestamp() * 1000)]
    assert db_conn.execute("SELECT ts FROM latest_prices WHERE symbol = 'AAPL.US'").fetchone() == (
        regular_0930.ts.astimezone(UTC),
    )


@pytest.mark.db
@pytest.mark.redis
def test_backfill_delayed_session_keeps_only_regular_session_bars(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    """B3: the nightly back-fill applies the same `[opens_at, closes_at)` bounds."""
    _seed_day_and_symbols(db_conn)
    pre_market = AlpacaBar(datetime(2030, 1, 2, 9, 15, tzinfo=ET), 33550, 33700, 33500, 33650, 60)
    last_regular = AlpacaBar(
        datetime(2030, 1, 2, 15, 45, tzinfo=ET), 34280, 34400, 34200, 34350, 800
    )
    after_hours = AlpacaBar(datetime(2030, 1, 2, 16, 0, tzinfo=ET), 34350, 34360, 34300, 34310, 50)
    client = _RecordingClient({"AAPL.US": [pre_market, last_regular, after_hours]})

    asyncio.run(
        backfill_delayed_session(
            SessionWindow(opens_at=OPENS_AT, closes_at=CLOSES_AT),
            now=datetime(2030, 1, 3, 0, 30, tzinfo=UTC),
            client=client,
            repo=UsBarsRepo(db_conn),
            freshness=Freshness(valkey_us, conn=db_conn),
            bus=valkey_us,
            symbols=["AAPL.US"],
        )
    )

    assert client.calls[0][2] == OPENS_AT
    stored = db_conn.execute(
        "SELECT ts FROM ohlcv_15m_delayed WHERE symbol = 'AAPL.US' ORDER BY ts"
    ).fetchall()
    assert [row[0] for row in stored] == [last_regular.ts.astimezone(UTC)]


@pytest.mark.db
@pytest.mark.redis
def test_poll_delayed_two_failures_mark_lost_and_one_success_resets(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    _seed_day_and_symbols(db_conn)
    repo = UsBarsRepo(db_conn)
    freshness = Freshness(valkey_us, conn=db_conn)
    bar_1500 = AlpacaBar(datetime(2030, 1, 2, 15, 0, tzinfo=ET), 33900, 34100, 33880, 34050, 1500)
    bar_1515 = AlpacaBar(datetime(2030, 1, 2, 15, 15, tzinfo=ET), 34050, 34200, 34000, 34150, 1200)

    asyncio.run(
        poll_delayed(
            datetime(2030, 1, 2, 15, 35, tzinfo=ET),
            client=_RecordingClient({"AAPL.US": [bar_1500]}),
            repo=repo,
            freshness=freshness,
            bus=valkey_us,
            symbols=["AAPL.US"],
        )
    )
    assert valkey_us.hget("fresh:AAPL.US", "class") == "delayed"

    fail1 = asyncio.run(
        poll_delayed(
            datetime(2030, 1, 2, 15, 40, tzinfo=ET),
            client=_RecordingClient(SourceUnavailable("timeout")),
            repo=repo,
            freshness=freshness,
            bus=valkey_us,
            symbols=["AAPL.US"],
        )
    )
    assert fail1.status == "failed"
    assert fail1.symbols_failed == 1
    assert valkey_us.get("fresh:fail:AAPL.US") == "1"
    assert valkey_us.hget("fresh:AAPL.US", "class") == "delayed"

    fail2 = asyncio.run(
        poll_delayed(
            datetime(2030, 1, 2, 15, 50, tzinfo=ET),
            client=_RecordingClient(SourceRateLimited("429")),
            repo=repo,
            freshness=freshness,
            bus=valkey_us,
            symbols=["AAPL.US"],
        )
    )
    assert fail2.status == "failed"
    assert valkey_us.get("fresh:fail:AAPL.US") == "2"
    assert valkey_us.hget("fresh:AAPL.US", "class") == "lost"

    recover = asyncio.run(
        poll_delayed(
            datetime(2030, 1, 2, 15, 55, tzinfo=ET),
            client=_RecordingClient({"AAPL.US": [bar_1515]}),
            repo=repo,
            freshness=freshness,
            bus=valkey_us,
            symbols=["AAPL.US"],
        )
    )
    assert recover.status == "success"
    assert valkey_us.hget("fresh:AAPL.US", "class") == "delayed"
    assert valkey_us.get("fresh:fail:AAPL.US") is None


@pytest.mark.db
@pytest.mark.redis
def test_poll_delayed_outside_session_skips_and_is_never_degraded(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    _seed_day_and_symbols(db_conn)
    freshness = Freshness(valkey_us, conn=db_conn)
    freshness.mark_success("AAPL.US", "delayed", datetime(2030, 1, 2, 10, 0, tzinfo=ET))
    client = _RecordingClient({"AAPL.US": []})

    outcome = asyncio.run(
        poll_delayed(
            datetime(2030, 1, 2, 16, 35, tzinfo=ET),
            client=client,
            repo=UsBarsRepo(db_conn),
            freshness=freshness,
            bus=valkey_us,
            symbols=["AAPL.US"],
        )
    )

    assert outcome.status == "closed"
    assert outcome.market_status == "closed"
    assert client.calls == []
    assert valkey_us.get("market:us:status") == "closed"


@pytest.mark.redis
def test_poll_delayed_batches_100_symbols_and_isolates_batch_failure(
    valkey_us: redis.Redis,
) -> None:
    class _MemoryRepo:
        def __init__(self) -> None:
            self.rows: dict[tuple[str, datetime], DelayedBarRow] = {}

        def session_for(self, market: str, moment: datetime) -> SessionWindow | None:
            del market, moment
            return SessionWindow(opens_at=OPENS_AT, closes_at=CLOSES_AT)

        def last_bar_times(self, symbols: Sequence[str]) -> dict[str, datetime]:
            del symbols
            return {}

        def upsert_bars(self, bars: Sequence[DelayedBarRow]) -> list[DelayedBarRow]:
            written: list[DelayedBarRow] = []
            for bar in bars:
                key = (bar.symbol, bar.ts)
                if key not in self.rows:
                    self.rows[key] = bar
                    written.append(bar)
            return written

        def session_summaries(
            self, symbols: Sequence[str], opens_at: datetime, closes_at: datetime
        ) -> dict[str, SessionBarSummary]:
            out: dict[str, SessionBarSummary] = {}
            for sym in symbols:
                sym_bars = sorted(
                    (
                        b
                        for (s, ts), b in self.rows.items()
                        if s == sym and opens_at <= ts < closes_at
                    ),
                    key=lambda b: b.ts,
                )
                if sym_bars:
                    out[sym] = SessionBarSummary(
                        symbol=sym,
                        open=sym_bars[0].open,
                        high=max(b.high for b in sym_bars),
                        low=min(b.low for b in sym_bars),
                        close=sym_bars[-1].close,
                        volume=sum(b.volume for b in sym_bars),
                        last_ts=sym_bars[-1].ts,
                    )
            return out

    class _PartialFailClient:
        def __init__(self) -> None:
            self.batch_sizes: list[int] = []

        async def bars(
            self,
            symbols: Sequence[str],
            timeframe: str,
            start: datetime,
            end: datetime,
            feed: str = "sip",
        ) -> dict[str, list[AlpacaBar]]:
            del timeframe, start, end, feed
            self.batch_sizes.append(len(symbols))
            if len(self.batch_sizes) == 2:
                raise SourceUnavailable("batch 2 transient error")
            bar_ts = datetime(2030, 1, 2, 14, 45, tzinfo=ET)
            return {sym: [AlpacaBar(bar_ts, 10000, 10100, 9900, 10050, 100)] for sym in symbols}

    symbols = [f"S{i:03d}.US" for i in range(250)]
    repo = _MemoryRepo()
    client = _PartialFailClient()
    freshness = Freshness(
        valkey_us,
        session_window=lambda _m, _dt: SessionWindow(opens_at=OPENS_AT, closes_at=CLOSES_AT),
    )

    outcome = asyncio.run(
        poll_delayed(
            datetime(2030, 1, 2, 15, 44, tzinfo=ET),
            client=client,
            repo=repo,
            freshness=freshness,
            bus=valkey_us,
            symbols=symbols,
        )
    )

    assert client.batch_sizes == [100, 100, 50]
    assert outcome.status == "partial"
    assert outcome.symbols_ok == 150
    assert outcome.symbols_failed == 100
    assert outcome.bars_written == 150
    assert valkey_us.get("fresh:fail:S100.US") == "1"
    assert valkey_us.hget("fresh:S000.US", "class") == "delayed"


@pytest.mark.redis
def test_poll_delayed_propagates_auth_error_after_marking_failure(
    valkey_us: redis.Redis,
) -> None:
    class _StubRepo:
        def session_for(self, market: str, moment: datetime) -> SessionWindow | None:
            del market, moment
            return SessionWindow(opens_at=OPENS_AT, closes_at=CLOSES_AT)

        def last_bar_times(self, symbols: Sequence[str]) -> dict[str, datetime]:
            del symbols
            return {}

        def upsert_bars(self, bars: Sequence[DelayedBarRow]) -> list[DelayedBarRow]:
            del bars
            return []

        def session_summaries(
            self, symbols: Sequence[str], opens_at: datetime, closes_at: datetime
        ) -> dict[str, SessionBarSummary]:
            del symbols, opens_at, closes_at
            return {}

    freshness = Freshness(
        valkey_us,
        session_window=lambda _m, _dt: SessionWindow(opens_at=OPENS_AT, closes_at=CLOSES_AT),
    )
    with pytest.raises(SourceAuthError):
        asyncio.run(
            poll_delayed(
                datetime(2030, 1, 2, 15, 44, tzinfo=ET),
                client=_RecordingClient(SourceAuthError("bad key")),
                repo=_StubRepo(),
                freshness=freshness,
                bus=valkey_us,
                symbols=["AAPL.US"],
            )
        )
    assert valkey_us.get("fresh:fail:AAPL.US") == "1"

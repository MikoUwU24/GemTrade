from __future__ import annotations

import asyncio
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import psycopg
import pytest

from gemtrade_data import cli
from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, SourceSwitchEvent
from gemtrade_data.international.delayed_poller import PollOutcome
from gemtrade_data.international.freshness import MarketStatus, SessionWindow
from gemtrade_data.international.intl_ingest import (
    IntlMarketDeps,
    IntlMarketLoop,
    LoopTiming,
    load_held_symbols,
    load_market_symbols,
    run_intl_ingest,
)

JST = ZoneInfo("Asia/Tokyo")
TSE_SESSION = SessionWindow(
    datetime(2031, 3, 3, 9, 0, tzinfo=JST).astimezone(UTC),
    datetime(2031, 3, 3, 15, 30, tzinfo=JST).astimezone(UTC),
    datetime(2031, 3, 3, 11, 30, tzinfo=JST).astimezone(UTC),
    datetime(2031, 3, 3, 12, 30, tzinfo=JST).astimezone(UTC),
)


def _tse_lookup(_market: str, moment: datetime) -> SessionWindow | None:
    if TSE_SESSION.opens_at <= moment < TSE_SESSION.closes_at:
        return TSE_SESSION
    return None


@dataclass
class _Recorder:
    polls: list[tuple[datetime, list[str]]] = field(default_factory=list)
    switches: list[tuple[str, str]] = field(default_factory=list)
    statuses: list[MarketStatus] = field(default_factory=list)
    fail: bool = False

    async def poll(self, now: datetime, symbols: Sequence[str]) -> PollOutcome:
        self.polls.append((now, list(symbols)))
        if self.fail:
            raise RuntimeError("yahoo exploded")
        return PollOutcome("success", len(symbols), 0, 0, len(symbols), 0, "open")

    def publish_sys(self, message: SessionEvent | ClockEvent | SourceSwitchEvent) -> int:
        assert isinstance(message, SourceSwitchEvent)
        self.switches.append((message.from_, message.to))
        return 1

    def status(self, _market: str, _now: datetime) -> MarketStatus:
        return self.statuses.pop(0) if self.statuses else "open"


def _loop(recorder: _Recorder, market: str = "tse") -> IntlMarketLoop:
    deps = IntlMarketDeps(
        market=market,
        poll_delayed=recorder.poll,
        session_lookup=_tse_lookup,
        market_status=recorder.status,
        bus=recorder,
        symbols=lambda: ["7203.T"],
    )
    return IntlMarketLoop(deps)


def test_polls_at_minute_1_16_31_46_while_the_delayed_window_is_open() -> None:
    recorder = _Recorder()
    loop = _loop(recorder)
    for minute in (0, 1, 2, 16, 31):
        asyncio.run(loop.tick(datetime(2031, 3, 3, 10, minute, tzinfo=JST)))
    assert [poll[0].astimezone(JST).minute for poll in recorder.polls] == [1, 16, 31]


def test_rfe6_polls_during_the_lunch_break_but_the_bar_filter_drops_break_bars() -> None:
    """The delayed window spans the break, so the 11:15 bar is fetched at 11:31 and 11:46."""
    recorder = _Recorder()
    loop = _loop(recorder)
    for at in (datetime(2031, 3, 3, 11, 31, tzinfo=JST), datetime(2031, 3, 3, 11, 46, tzinfo=JST)):
        asyncio.run(loop.tick(at))
    assert len(recorder.polls) == 2


def test_rfe7_degraded_switch_is_announced_once_and_recovery_once() -> None:
    recorder = _Recorder(statuses=["open", "degraded", "degraded", "open"])
    loop = _loop(recorder)
    start = datetime(2031, 3, 3, 10, 0, tzinfo=JST)
    for offset in range(4):
        asyncio.run(loop.tick(start + timedelta(minutes=offset)))
    assert recorder.switches == [("yahoo", "degraded"), ("degraded", "yahoo")]


def test_a_failing_poll_does_not_raise_out_of_the_tick() -> None:
    recorder = _Recorder(fail=True)
    loop = _loop(recorder)
    assert asyncio.run(loop.tick(datetime(2031, 3, 3, 10, 1, tzinfo=JST))) == "open"


def test_one_market_crashing_every_tick_does_not_stop_another() -> None:
    healthy = _Recorder()
    broken = _Recorder()

    def explode(_market: str, _now: datetime) -> MarketStatus:
        raise ConnectionError("valkey down")

    markets = [
        IntlMarketDeps(
            "tse", healthy.poll, _tse_lookup, healthy.status, healthy, lambda: ["7203.T"]
        ),
        IntlMarketDeps("xetra", broken.poll, _tse_lookup, explode, broken, lambda: ["SAP.DE"]),
    ]
    clock_values = iter(datetime(2031, 3, 3, 10, minute, tzinfo=JST) for minute in range(1, 40))

    async def no_sleep(_seconds: float) -> None:
        return None

    timing = LoopTiming(clock=lambda: next(clock_values), sleep=no_sleep, max_ticks=3)
    asyncio.run(run_intl_ingest(markets, timing=timing, stop=asyncio.Event()))
    assert healthy.polls


def test_cli_parses_ingest_intl_markets() -> None:
    assert cli._parse_args(["ingest-intl"]).markets == ("xetra", "lse", "paris", "tse")
    assert cli._parse_args(["ingest-intl", "--markets", "tse,lse"]).markets == ("tse", "lse")
    with pytest.raises(SystemExit):
        cli._parse_args(["ingest-intl", "--markets", "us"])


def _seed_eu_jp(conn: psycopg.Connection) -> None:
    conn.execute(
        """
        INSERT INTO instruments
          (symbol, exchange, name, kind, price_scale, status, market, currency)
        VALUES
          ('ZZSAP.DE', 'XETRA', 'SAP', 'stock', 2, 'listed', 'xetra', 'EUR'),
          ('ZZOLD.DE', 'XETRA', 'Old', 'stock', 2, 'listed', 'xetra', 'EUR'),
          ('ZZAAPL.US', 'NASDAQ', 'Apple', 'stock', 2, 'listed', 'us', 'USD')
        ON CONFLICT (symbol) DO NOTHING
        """
    )
    conn.execute(
        "INSERT INTO instrument_groups (code, symbol) VALUES ('XETRA_UNIVERSE', 'ZZSAP.DE') "
        "ON CONFLICT DO NOTHING"
    )


@pytest.mark.db
def test_held_symbols_of_one_market_only(db_conn: psycopg.Connection) -> None:
    _seed_eu_jp(db_conn)
    user_id = str(uuid.uuid4())
    account_id = str(uuid.uuid4())
    created = datetime(2031, 3, 1, tzinfo=UTC)
    db_conn.execute(
        "INSERT INTO users"
        " (id, email, password_hash, nickname, terms_accepted_at, email_verified_at)"
        " VALUES (%s, %s, 'hash', %s, %s, %s)",
        (user_id, f"ie-{user_id}@example.com", f"ie-{user_id[:8]}", created, created),
    )
    db_conn.execute(
        "INSERT INTO paper_accounts"
        " (id, user_id, kind, purpose, period_no, initial_cash, status, created_at)"
        " VALUES (%s, %s, 'international', 'personal', 1, 0, 'active', %s)",
        (account_id, user_id, created),
    )
    for symbol in ("ZZOLD.DE", "ZZAAPL.US"):
        db_conn.execute(
            "INSERT INTO positions"
            " (account_id, symbol, qty_available, qty_held, qty_pending, avg_cost)"
            " VALUES (%s, %s, 5, 0, 0, 100)",
            (account_id, symbol),
        )
    assert load_held_symbols(db_conn, "xetra") == ["ZZOLD.DE"]
    assert load_market_symbols(db_conn, "xetra") == ["ZZOLD.DE", "ZZSAP.DE"]

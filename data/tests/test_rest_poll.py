import asyncio
import contextlib
import datetime
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from gemtrade_data.adapters.base import SourceSymbolError, SourceUnavailable
from gemtrade_data.contracts._generated import Phase, SessionEvent, Tick
from gemtrade_data.realtime.dnse_budget import POLL_SHARE, TRADES_DAILY_LIMIT, TRADES_HOURLY_LIMIT
from gemtrade_data.realtime.dnse_trades import TradeRow
from gemtrade_data.realtime.reference_prices import InstrumentMeta
from gemtrade_data.realtime.rest_poll import SESSION_SECONDS, RestPollSource, poll_interval_s
from gemtrade_data.realtime.sources import DISCONNECTED, SourceItem

FIXTURES = Path(__file__).parent / "fixtures" / "dnse_stream"
REST_TRADES: list[dict[str, Any]] = json.loads(
    (FIXTURES / "rest_trades.json").read_text(encoding="utf-8")
)
FPT_ROWS = [row for row in REST_TRADES if row["symbol"] == "FPT"][:3]  # seq 20, 50, 70
NOW = datetime.datetime(2026, 11, 23, 3, 0, tzinfo=datetime.UTC)
NOW_MS = int(NOW.timestamp() * 1000)
INSTRUMENTS = {
    "FPT": InstrumentMeta("FPT", "stock", "HOSE", 0),
    "HPG": InstrumentMeta("HPG", "stock", "HOSE", 0),
    "VN30": InstrumentMeta("VN30", "index", "INDEX", 2),
}


class MovingClock:
    def __init__(self) -> None:
        self.current = NOW

    def now(self) -> datetime.datetime:
        return self.current

    def trading_date(self) -> datetime.date:
        return self.current.date()


class ScriptedHistory:
    """Per symbol, each call returns the next scripted response (or raises it)."""

    def __init__(self, responses: dict[str, list[list[TradeRow] | Exception]]) -> None:
        self._responses = responses
        self.calls: list[tuple[str, int, int]] = []

    def trades(self, symbol: str, since_ms: int, until_ms: int) -> list[TradeRow]:
        self.calls.append((symbol, since_ms, until_ms))
        queue = self._responses.get(symbol, [])
        response = queue.pop(0) if queue else []
        if isinstance(response, Exception):
            raise response
        return response


class FakeSessions:
    def __init__(self) -> None:
        self.calls = 0

    def current_sessions(self) -> list[SessionEvent]:
        self.calls += 1
        return [SessionEvent(v=1, kind="session", market="HOSE", phase=Phase.CONT, ts=self.calls)]


def _source(
    history: ScriptedHistory,
    *,
    symbols: list[str] | None = None,
    in_session: bool = True,
    sessions: FakeSessions | None = None,
    clock: MovingClock | None = None,
) -> RestPollSource:
    moving = clock or MovingClock()

    async def advance(seconds: float) -> None:
        moving.current += datetime.timedelta(seconds=seconds)
        await asyncio.sleep(0)

    return RestPollSource(
        history,
        symbols or ["FPT"],
        instruments=INSTRUMENTS,
        clock=moving,
        session=lambda _now: in_session,
        sessions=sessions,
        sleep=advance,
    )


def _take(
    source: RestPollSource, until: Callable[[list[SourceItem]], bool], timeout_s: float = 2.0
) -> list[SourceItem]:
    async def go() -> list[SourceItem]:
        items: list[SourceItem] = []
        stream = source.stream()
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(timeout_s):
                async for item in stream:
                    items.append(item)
                    if until(items):
                        break
        await stream.aclose()
        return items

    return asyncio.run(go())


def _ticks(count: int) -> Callable[[list[SourceItem]], bool]:
    return lambda items: sum(isinstance(item, Tick) for item in items) >= count


def _seqs(items: list[SourceItem]) -> list[int | None]:
    return [item.seq for item in items if isinstance(item, Tick)]


def test_emits_only_trades_it_has_not_emitted_before() -> None:
    history = ScriptedHistory({"FPT": [FPT_ROWS[:2], FPT_ROWS[1:3]]})
    items = _take(_source(history), _ticks(3))
    assert _seqs(items) == [20, 50, 70]
    assert {item.src for item in items if isinstance(item, Tick)} == {"rest_poll"}


def test_next_poll_starts_at_the_last_trade_time_and_the_first_at_startup() -> None:
    history = ScriptedHistory({"FPT": [FPT_ROWS[:1], FPT_ROWS[1:2]]})
    items = _take(_source(history), _ticks(2))
    first = items[0]
    assert isinstance(first, Tick)
    assert history.calls[0][1] == NOW_MS
    assert history.calls[1][1] == first.ts


def test_no_requests_outside_the_session() -> None:
    history = ScriptedHistory({"FPT": [FPT_ROWS]})
    items = _take(_source(history, in_session=False), lambda _items: False, timeout_s=0.2)
    assert history.calls == []
    assert items == []


def test_index_symbols_are_not_polled() -> None:
    history = ScriptedHistory({"FPT": [FPT_ROWS[:1]]})
    _take(_source(history, symbols=["FPT", "VN30"]), _ticks(1))
    assert {call[0] for call in history.calls} == {"FPT"}


def test_failed_poll_reports_one_disconnect_and_recovers() -> None:
    outage = SourceUnavailable("HTTP 429")
    history = ScriptedHistory({"FPT": [outage, outage, FPT_ROWS[:1]]})
    items = _take(_source(history), _ticks(1))
    assert items[0] is DISCONNECTED
    assert isinstance(items[1], Tick)


def test_symbol_unknown_to_dnse_is_dropped_and_the_rest_keep_polling() -> None:
    history = ScriptedHistory(
        {"HPG": [SourceSymbolError("invalid symbol")], "FPT": [[], [], FPT_ROWS[:1]]}
    )
    items = _take(_source(history, symbols=["HPG", "FPT"]), _ticks(1))
    assert _seqs(items) == [20]
    assert DISCONNECTED not in items
    assert [call[0] for call in history.calls].count("HPG") == 1


def test_sessions_are_seeded_at_start_and_refreshed_every_minute_in_session() -> None:
    sessions = FakeSessions()
    clock = MovingClock()
    history = ScriptedHistory({})
    items = _take(
        _source(history, sessions=sessions, clock=clock),
        lambda found: sum(isinstance(item, SessionEvent) for item in found) >= 3,
    )
    assert [item.ts for item in items if isinstance(item, SessionEvent)] == [1, 2, 3]
    assert clock.current - NOW >= datetime.timedelta(seconds=120)
    # Between refreshes it polled trades several times (5 s interval, one symbol).
    assert len(history.calls) >= 20


def test_sessions_are_seeded_at_start_even_outside_the_session() -> None:
    sessions = FakeSessions()
    items = _take(
        _source(ScriptedHistory({}), in_session=False, sessions=sessions),
        lambda found: len(found) >= 1,
    )
    assert isinstance(items[0], SessionEvent)


def test_interval_spends_at_most_the_poll_share_of_the_hourly_and_daily_quota() -> None:
    assert poll_interval_s(1) == 5.0
    for symbols in (10, 25, 80):
        interval = poll_interval_s(symbols)
        assert 3600 * symbols / interval <= TRADES_HOURLY_LIMIT * POLL_SHARE + 1e-6
        assert SESSION_SECONDS * symbols / interval <= TRADES_DAILY_LIMIT * POLL_SHARE + 1e-6
    assert poll_interval_s(25) == pytest.approx(25 * 3600 / (TRADES_HOURLY_LIMIT * POLL_SHARE))


def test_an_interval_over_budget_is_refused() -> None:
    with pytest.raises(ValueError, match="budget"):
        RestPollSource(
            ScriptedHistory({}),
            ["FPT"],
            instruments=INSTRUMENTS,
            clock=MovingClock(),
            session=lambda _now: True,
            interval_s=0.1,
        )


def test_rest_poll_sessions_are_authoritative() -> None:
    assert _source(ScriptedHistory({})).authoritative_sessions is True


def test_rest_poll_is_seq_deduplicated() -> None:
    assert _source(ScriptedHistory({})).seq_dedupe is True

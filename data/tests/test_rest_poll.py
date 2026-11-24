import asyncio
import datetime
import json
from pathlib import Path
from typing import Any

import pytest

from gemtrade_data.adapters.base import SourceUnavailable
from gemtrade_data.contracts._generated import Tick
from gemtrade_data.realtime.dnse_trades import TradeRow
from gemtrade_data.realtime.reference_prices import InstrumentMeta
from gemtrade_data.realtime.rest_poll import RestPollSource, poll_interval_s
from gemtrade_data.realtime.sources import DISCONNECTED, SourceItem

FIXTURES = Path(__file__).parent / "fixtures" / "dnse_stream"
REST_TRADES: list[dict[str, Any]] = json.loads((FIXTURES / "rest_trades.json").read_text())
FPT_ROWS = [row for row in REST_TRADES if row["symbol"] == "FPT"][:3]  # seq 20, 50, 70
NOW = datetime.datetime(2026, 11, 23, 3, 0, tzinfo=datetime.UTC)
NOW_MS = int(NOW.timestamp() * 1000)
INSTRUMENTS = {
    "FPT": InstrumentMeta("FPT", "stock", "HOSE", 0),
    "VN30": InstrumentMeta("VN30", "index", "INDEX", 2),
}


class FixedClock:
    def now(self) -> datetime.datetime:
        return NOW

    def trading_date(self) -> datetime.date:
        return NOW.date()


class ScriptedHistory:
    """Each call returns the next scripted page (or raises it)."""

    def __init__(self, responses: list[list[TradeRow] | Exception]) -> None:
        self._responses = responses
        self.calls: list[tuple[str, int, int]] = []

    def trades(self, symbol: str, since_ms: int, until_ms: int) -> list[TradeRow]:
        self.calls.append((symbol, since_ms, until_ms))
        response = self._responses.pop(0) if self._responses else []
        if isinstance(response, Exception):
            raise response
        return response


async def _no_sleep(_seconds: float) -> None:
    await asyncio.sleep(0)


def _take(source: RestPollSource, count: int) -> list[SourceItem]:
    async def go() -> list[SourceItem]:
        items: list[SourceItem] = []
        stream = source.stream()
        async with asyncio.timeout(2):
            async for item in stream:
                items.append(item)
                if len(items) >= count:
                    break
        await stream.aclose()
        return items

    return asyncio.run(go())


def _source(history: ScriptedHistory, symbols: list[str] | None = None) -> RestPollSource:
    return RestPollSource(
        history,
        symbols or ["FPT"],
        instruments=INSTRUMENTS,
        clock=FixedClock(),
        sleep=_no_sleep,
    )


def test_emits_only_trades_it_has_not_emitted_before() -> None:
    history = ScriptedHistory([FPT_ROWS[:2], FPT_ROWS[1:3]])
    items = _take(_source(history), 3)
    assert [item.seq for item in items if isinstance(item, Tick)] == [20, 50, 70]
    assert {item.src for item in items if isinstance(item, Tick)} == {"rest_poll"}


def test_next_poll_starts_at_the_last_trade_time_and_the_first_at_startup() -> None:
    history = ScriptedHistory([FPT_ROWS[:1], FPT_ROWS[1:2]])
    items = _take(_source(history), 2)
    first = items[0]
    assert isinstance(first, Tick)
    assert history.calls[0][1] == NOW_MS
    assert history.calls[1][1] == first.ts


def test_index_symbols_are_not_polled() -> None:
    history = ScriptedHistory([FPT_ROWS[:1]])
    _take(_source(history, ["FPT", "VN30"]), 1)
    assert {call[0] for call in history.calls} == {"FPT"}


def test_failed_poll_reports_one_disconnect_and_recovers() -> None:
    outage = SourceUnavailable("HTTP 429")
    history = ScriptedHistory([outage, outage, FPT_ROWS[:1]])
    items = _take(_source(history), 2)
    assert items[0] is DISCONNECTED
    assert isinstance(items[1], Tick)


def test_interval_keeps_polling_under_the_hourly_trades_budget() -> None:
    assert poll_interval_s(5) == 5.0
    assert poll_interval_s(25) == pytest.approx(10.0)
    assert 3600 * 25 / poll_interval_s(25) <= 9_000


def test_an_interval_over_budget_is_refused() -> None:
    with pytest.raises(ValueError, match="budget"):
        RestPollSource(
            ScriptedHistory([]),
            ["FPT"],
            instruments=INSTRUMENTS,
            clock=FixedClock(),
            interval_s=0.1,
        )

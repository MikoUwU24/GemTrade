"""Orchestration of `ingest-intl`: Yahoo 15-minute delayed bars for XETRA, LSE, Paris and TSE.

One loop per market (F-31, D5, BR-175, BR-176). Each polls at minute 1/16/31/46 while the market's
delayed window is open, keeps `market:{m}:status` current and announces `source_switch` on
`sys:session:{m}` when the market enters or leaves degraded mode. A failing market never stops
the others.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

import psycopg

from gemtrade_data.international.alpaca_client import wait_or_stop
from gemtrade_data.international.delayed_poller import PollOutcome, delayed_poll_session
from gemtrade_data.international.freshness import MarketStatus, SessionLookup
from gemtrade_data.international.markets import market_info
from gemtrade_data.international.us_ingest import (
    DEFAULT_TICK_INTERVAL_S,
    DEGRADED_SOURCE_NAME,
    DELAYED_SLOT_OFFSET,
    SysBus,
    _emit_switch,
    _error_backoff_s,
    _next_sleep_s,
    delayed_slots_due,
)

logger = logging.getLogger(__name__)

YAHOO_SOURCE_NAME = "yahoo"

_LOAD_BASKET_SQL = """
SELECT g.symbol
FROM instrument_groups g
JOIN instruments i ON i.symbol = g.symbol
WHERE g.code = %s
  AND i.market = %s
  AND i.status = 'listed'
ORDER BY g.symbol
"""

# BR-171: a symbol that left its basket is polled while any international position holds it.
_LOAD_HELD_SQL = """
SELECT DISTINCT p.symbol
FROM positions p
JOIN paper_accounts a ON a.id = p.account_id
JOIN instruments i ON i.symbol = p.symbol
WHERE a.kind = 'international'
  AND i.market = %s
  AND i.status = 'listed'
  AND p.qty_available + p.qty_held + p.qty_pending > 0
ORDER BY p.symbol
"""


def load_held_symbols(conn: psycopg.Connection, market: str) -> list[str]:
    """Listed symbols of `market` with a non-zero position on any international account."""
    return [str(row[0]) for row in conn.execute(_LOAD_HELD_SQL, (market,)).fetchall()]


def load_market_symbols(conn: psycopg.Connection, market: str) -> list[str]:
    """The market's basket (`{MARKET}_UNIVERSE`) plus held symbols that left it (BR-171)."""
    group = market_info(market).universe_group
    basket = [str(row[0]) for row in conn.execute(_LOAD_BASKET_SQL, (group, market)).fetchall()]
    return sorted(set(basket) | set(load_held_symbols(conn, market)))


DelayedPollFn = Callable[[datetime, Sequence[str]], Awaitable[PollOutcome]]


@dataclass(frozen=True, slots=True)
class IntlMarketDeps:
    """What one market loop needs; every dependency is injected so tests run without I/O."""

    market: str
    poll_delayed: DelayedPollFn
    session_lookup: SessionLookup
    market_status: Callable[[str, datetime], MarketStatus]
    bus: SysBus
    symbols: Callable[[], Sequence[str]]


class IntlMarketLoop:
    """Poll slots and the open/degraded state machine of one market."""

    def __init__(self, deps: IntlMarketDeps, prev_status: MarketStatus | None = None) -> None:
        self._deps = deps
        self._prev_status = prev_status
        self._last_slot_check: datetime | None = None

    async def _poll_if_due(self, now_utc: datetime) -> PollOutcome | None:
        previous = self._last_slot_check or now_utc - DELAYED_SLOT_OFFSET
        due = delayed_slots_due(previous, now_utc)
        self._last_slot_check = now_utc
        market = self._deps.market
        if not due or delayed_poll_session(self._deps.session_lookup, market, now_utc) is None:
            return None
        try:
            return await self._deps.poll_delayed(now_utc, self._deps.symbols())
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("%s delayed poll raised unexpected error: %s", market, exc)
            return None

    async def tick(self, now: datetime) -> MarketStatus:
        now_utc = now.astimezone(UTC)
        await self._poll_if_due(now_utc)
        status = self._deps.market_status(self._deps.market, now_utc)
        if status == "degraded" and self._prev_status != "degraded":
            _emit_switch(self._deps.bus, YAHOO_SOURCE_NAME, DEGRADED_SOURCE_NAME, now_utc)
        elif status == "open" and self._prev_status == "degraded":
            _emit_switch(self._deps.bus, DEGRADED_SOURCE_NAME, YAHOO_SOURCE_NAME, now_utc)
        self._prev_status = status
        return status


@dataclass(frozen=True, slots=True)
class LoopTiming:
    clock: Callable[[], datetime]
    sleep: Callable[[float], Awaitable[None]]
    tick_interval_s: float = DEFAULT_TICK_INTERVAL_S
    max_ticks: int | None = None


async def _run_market(
    loop: IntlMarketLoop, market: str, timing: LoopTiming, stop: asyncio.Event
) -> None:
    consecutive_errors = 0
    ticks = 0
    while not stop.is_set():
        try:
            await loop.tick(timing.clock())
            consecutive_errors = 0
            delay_s = _next_sleep_s(timing.clock().astimezone(UTC), timing.tick_interval_s)
        except Exception as exc:
            # A DB or Valkey blip costs this market one tick, not the process.
            consecutive_errors += 1
            delay_s = _error_backoff_s(consecutive_errors, timing.tick_interval_s)
            logger.error(
                "ingest-intl %s tick failed (%d in a row), retrying in %.0f s: %r",
                market,
                consecutive_errors,
                delay_s,
                exc,
                exc_info=exc,
            )
        ticks += 1
        if timing.max_ticks is not None and ticks >= timing.max_ticks:
            return
        await wait_or_stop(timing.sleep, delay_s, stop)


async def run_intl_ingest(
    markets: Sequence[IntlMarketDeps],
    *,
    timing: LoopTiming,
    stop: asyncio.Event,
) -> None:
    """Run one loop per market until `stop` is set (or each loop ran `timing.max_ticks`)."""
    async with asyncio.TaskGroup() as group:
        for deps in markets:
            group.create_task(_run_market(IntlMarketLoop(deps), deps.market, timing, stop))

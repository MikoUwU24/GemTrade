"""Standby source polling DNSE REST trade history (provisional, see p2-dnse-stream.md (b)).

Real ticks with side and cumulative volume, not candle diffs, so a failover keeps per-trade
volume. Freshness inside a session is still to be measured live.
"""

import asyncio
import datetime
import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence

from gemtrade_data.adapters.base import SourceAuthError, SourceSymbolError, SourceUnavailable
from gemtrade_data.contracts._generated import SessionEvent
from gemtrade_data.marketdata.clock import MarketClock
from gemtrade_data.realtime.dnse_budget import POLL_SHARE, TRADES_DAILY_LIMIT, TRADES_HOURLY_LIMIT
from gemtrade_data.realtime.dnse_messages import DnseFeedState, Instruments, PricedInstrument
from gemtrade_data.realtime.dnse_sessions import SessionSnapshot
from gemtrade_data.realtime.dnse_trades import TradeHistory
from gemtrade_data.realtime.session_hours import SESSIONS, SessionPolicy
from gemtrade_data.realtime.sources import DISCONNECTED, SourceItem

logger = logging.getLogger(__name__)

SOURCE_NAME = "rest_poll"
MS_PER_SECOND = 1000
SECONDS_PER_HOUR = 3600
MIN_INTERVAL_S = 5.0
# How often an idle (out-of-session) poller looks at the clock again.
IDLE_CHECK_S = 30.0
# Phase refresh while in session; 4 requests each, far under trading-session's 1,000/h.
SESSION_SEED_INTERVAL_S = 60.0
SESSION_SECONDS = sum(
    (
        datetime.datetime.combine(datetime.date.min, end)
        - datetime.datetime.combine(datetime.date.min, start)
    ).total_seconds()
    for start, end in SESSIONS
)

Sleep = Callable[[float], Awaitable[None]]


def poll_interval_s(symbol_count: int) -> float:
    """Shortest round interval (one request per symbol per round) that keeps polling within
    `POLL_SHARE` of both the hourly and the daily trades quota; the remainder is left for the
    stream's reconnect backfill on the same key."""
    hourly = symbol_count * SECONDS_PER_HOUR / (TRADES_HOURLY_LIMIT * POLL_SHARE)
    daily = symbol_count * SESSION_SECONDS / (TRADES_DAILY_LIMIT * POLL_SHARE)
    return max(MIN_INTERVAL_S, hourly, daily)


class RestPollSource:
    """Polls `/price/{symbol}/trades` from the last seen trade and emits only new trades.

    Polls only inside the session (`session` policy), so the daily quota is spent on trading
    hours. Phases are seeded from REST at start and refreshed every minute in session, because
    this source has no push channel for them.
    """

    name = SOURCE_NAME
    authoritative_sessions = True
    seq_dedupe = True

    def __init__(
        self,
        history: TradeHistory,
        symbols: Sequence[str],
        *,
        instruments: Instruments,
        clock: MarketClock,
        session: SessionPolicy,
        sessions: SessionSnapshot | None = None,
        interval_s: float | None = None,
        sleep: Sleep = asyncio.sleep,
        reload_instruments: Callable[[], Instruments] | None = None,
    ) -> None:
        self._instruments: dict[str, PricedInstrument] = dict(instruments)
        self._reload_instruments = reload_instruments
        traded = [symbol for symbol in dict.fromkeys(symbols) if symbol in self._instruments]
        self._symbols = [symbol for symbol in traded if self._instruments[symbol].kind != "index"]
        skipped = sorted(set(symbols) - set(self._symbols))
        if skipped:
            logger.warning(
                "rest_poll ignores %s (index or unknown symbols have no trades)", skipped
            )
        floor = poll_interval_s(len(self._symbols))
        if interval_s is not None and interval_s < floor:
            raise ValueError(
                f"rest_poll every {interval_s}s for {len(self._symbols)} symbols exceeds its "
                f"share of the DNSE trades budget; use at least {floor:.1f}s"
            )
        self._interval_s = interval_s or floor
        self._history = history
        self._clock = clock
        self._session = session
        self._sessions = sessions
        self._sleep = sleep
        self._feed = DnseFeedState(self._instruments, src=SOURCE_NAME)
        self._failing = False

    @property
    def symbols(self) -> tuple[str, ...]:
        return tuple(self._symbols)

    @property
    def interval_s(self) -> float:
        return self._interval_s

    def subscribe(self, symbols: Sequence[str]) -> None:
        """Add symbols to the polling list and adjust the interval floor if needed."""
        pending = [sym for sym in dict.fromkeys(symbols) if sym not in self._symbols]
        if not pending:
            return
        if any(sym not in self._instruments for sym in pending) and self._reload_instruments:
            try:
                self._instruments.update(self._reload_instruments())
            except Exception as exc:
                logger.warning("rest_poll failed to reload instruments (%r)", exc)
        for symbol in pending:
            meta = self._instruments.get(symbol)
            if meta is None or meta.kind == "index":
                logger.warning(
                    "rest_poll ignores dynamic subscribe for unknown/index symbol %s", symbol
                )
                continue
            self._symbols.append(symbol)
        self._interval_s = max(self._interval_s, poll_interval_s(len(self._symbols)))

    def unsubscribe(self, symbols: Sequence[str]) -> None:
        """Remove symbols from the polling list."""
        removing = set(symbols)
        if not removing:
            return
        self._symbols = [sym for sym in self._symbols if sym not in removing]

    async def stream(self) -> AsyncIterator[SourceItem]:
        started_ms = self._now_ms()
        for event in await self._current_sessions():
            yield event
        last_seed_ms = self._now_ms()
        while True:
            if not self._session(self._clock.now()):
                await self._sleep(IDLE_CHECK_S)
                continue
            if self._now_ms() - last_seed_ms >= SESSION_SEED_INTERVAL_S * MS_PER_SECOND:
                for event in await self._current_sessions():
                    yield event
                last_seed_ms = self._now_ms()
            until_ms = self._now_ms()
            for symbol in list(self._symbols):
                since_ms = self._feed.last_trade_ms(symbol) or started_ms
                for item in await self._poll(symbol, since_ms, until_ms):
                    yield item
            await self._sleep(self._interval_s)

    async def _poll(self, symbol: str, since_ms: int, until_ms: int) -> list[SourceItem]:
        try:
            rows = await asyncio.to_thread(self._history.trades, symbol, since_ms, until_ms)
        except SourceSymbolError as exc:
            self._symbols.remove(symbol)
            logger.warning("rest_poll: DNSE does not know %s (%s); dropped", symbol, exc)
            return []
        except (SourceUnavailable, SourceAuthError) as exc:
            if self._failing:
                return []
            self._failing = True
            logger.warning("rest_poll failed for %s (%s)", symbol, exc)
            return [DISCONNECTED]
        self._failing = False
        return list(self._feed.accept_trade_rows(rows))

    async def _current_sessions(self) -> list[SessionEvent]:
        if self._sessions is None:
            return []
        return await asyncio.to_thread(self._sessions.current_sessions)

    def _now_ms(self) -> int:
        return int(self._clock.now().timestamp() * MS_PER_SECOND)

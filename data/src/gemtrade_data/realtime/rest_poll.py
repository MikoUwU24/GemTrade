"""Standby source polling DNSE REST trade history (provisional, see p2-dnse-stream.md (b)).

Real ticks with side and cumulative volume, not candle diffs, so a failover keeps per-trade
volume. Freshness inside a session is still to be measured live.
"""

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence

from gemtrade_data.adapters.base import SourceAuthError, SourceUnavailable
from gemtrade_data.marketdata.clock import MarketClock
from gemtrade_data.realtime.dnse_messages import DnseFeedState, Instruments
from gemtrade_data.realtime.dnse_trades import TradeHistory
from gemtrade_data.realtime.sources import DISCONNECTED, SourceItem

logger = logging.getLogger(__name__)

SOURCE_NAME = "rest_poll"
MS_PER_SECOND = 1000
SECONDS_PER_HOUR = 3600
# DNSE allows 10,000 trades requests per hour per key; keep 10% for backfills and retries.
HOURLY_REQUEST_BUDGET = 9_000
MIN_INTERVAL_S = 5.0

Sleep = Callable[[float], Awaitable[None]]


def poll_interval_s(symbol_count: int) -> float:
    """Shortest interval that keeps one request per symbol per round under the budget
    (`max(5 s, 0.4 s x symbols)`)."""
    return max(MIN_INTERVAL_S, symbol_count * SECONDS_PER_HOUR / HOURLY_REQUEST_BUDGET)


class RestPollSource:
    """Polls `/price/{symbol}/trades` from the last seen trade and emits only new trades."""

    name = SOURCE_NAME

    def __init__(
        self,
        history: TradeHistory,
        symbols: Sequence[str],
        *,
        instruments: Instruments,
        clock: MarketClock,
        interval_s: float | None = None,
        sleep: Sleep = asyncio.sleep,
    ) -> None:
        traded = [symbol for symbol in dict.fromkeys(symbols) if symbol in instruments]
        self._symbols = [symbol for symbol in traded if instruments[symbol].kind != "index"]
        skipped = sorted(set(symbols) - set(self._symbols))
        if skipped:
            logger.warning(
                "rest_poll ignores %s (index or unknown symbols have no trades)", skipped
            )
        floor = poll_interval_s(len(self._symbols))
        if interval_s is not None and interval_s < floor:
            raise ValueError(
                f"rest_poll every {interval_s}s for {len(self._symbols)} symbols exceeds the DNSE "
                f"trades budget ({HOURLY_REQUEST_BUDGET}/h); use at least {floor:.1f}s"
            )
        self._interval_s = interval_s or floor
        self._history = history
        self._clock = clock
        self._sleep = sleep
        self._feed = DnseFeedState(instruments, src=SOURCE_NAME)

    async def stream(self) -> AsyncIterator[SourceItem]:
        started_ms = self._now_ms()
        failing = False
        while True:
            until_ms = self._now_ms()
            for symbol in self._symbols:
                since_ms = self._feed.last_trade_ms(symbol) or started_ms
                try:
                    rows = await asyncio.to_thread(self._history.trades, symbol, since_ms, until_ms)
                except (SourceUnavailable, SourceAuthError) as exc:
                    if not failing:
                        logger.warning("rest_poll failed for %s (%s)", symbol, exc)
                        yield DISCONNECTED
                    failing = True
                    continue
                failing = False
                for tick in self._feed.accept_trade_rows(rows):
                    yield tick
            await self._sleep(self._interval_s)

    def _now_ms(self) -> int:
        return int(self._clock.now().timestamp() * MS_PER_SECOND)

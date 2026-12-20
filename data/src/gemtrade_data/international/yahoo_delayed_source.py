"""Yahoo 15-minute delayed bars for XETRA, LSE, Euronext Paris and TSE (F-31, D4, BR-175).

Implements the `AlpacaBarClient` protocol of `delayed_poller`, so `poll_delayed` runs unchanged:
the 15-minute delay cutoff, session filter and freshness all stay in the poller. Yahoo has no
batch endpoint, so symbols are fetched one by one with a pause between requests.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Sequence
from datetime import datetime
from typing import Protocol

from gemtrade_data.adapters.base import SourceRateLimited, SourceSymbolError, SourceUnavailable
from gemtrade_data.international.alpaca_client import AlpacaBar
from gemtrade_data.international.delayed_poller import PartialBarsError
from gemtrade_data.international.markets import MarketInfo, quote_units
from gemtrade_data.international.symbols import to_yahoo_eu_jp
from gemtrade_data.international.yahoo_client import YAHOO_PACE_S, YahooChart

logger = logging.getLogger(__name__)

YAHOO_15M_INTERVAL = "15m"
_LSE_MARKET = "lse"

Sleep = Callable[[float], Awaitable[None]]


class AsyncYahooChartClient(Protocol):
    async def chart(
        self,
        symbol: str,
        *,
        interval: str = "1d",
        range_str: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
        events: str | None = None,
        price_scale: int = 2,
    ) -> YahooChart: ...


def _bars_in_window(chart: YahooChart, start: datetime, end: datetime) -> list[AlpacaBar]:
    return [
        AlpacaBar(
            ts=bar.ts,
            open=bar.open,
            high=bar.high,
            low=bar.low,
            close=bar.close,
            volume=bar.volume,
        )
        for bar in chart.bars
        if start <= bar.ts <= end
    ]


class YahooDelayedSource:
    """Per-market Yahoo 15-minute bar client (prices in the market's `price_scale`)."""

    def __init__(
        self,
        client: AsyncYahooChartClient,
        market: MarketInfo,
        *,
        pace_s: float = YAHOO_PACE_S,
        sleep: Sleep = asyncio.sleep,
    ) -> None:
        self._client = client
        self._market = market
        self._pace_s = pace_s
        self._sleep = sleep

    async def _fetch(self, symbol: str, start: datetime, end: datetime) -> list[AlpacaBar]:
        chart = await self._client.chart(
            to_yahoo_eu_jp(symbol),
            interval=YAHOO_15M_INTERVAL,
            start=start,
            end=end,
            price_scale=self._market.price_scale,
        )
        # LSE prices are hundredths of a penny; a pound-quoted payload would be off by 100.
        expected = quote_units(symbol).yahoo_currency
        if self._market.market == _LSE_MARKET and chart.currency != expected:
            raise SourceUnavailable(
                f"Yahoo quoted {symbol} in {chart.currency!r}, expected {expected}; bars skipped"
            )
        return _bars_in_window(chart, start, end)

    async def bars(
        self,
        symbols: Sequence[str],
        timeframe: str,
        start: datetime,
        end: datetime,
        feed: str = "sip",
    ) -> dict[str, list[AlpacaBar]]:
        del timeframe, feed  # Yahoo serves one delayed 15-minute feed per symbol.
        fetched: dict[str, list[AlpacaBar]] = {}
        failed: list[str] = []
        for index, symbol in enumerate(symbols):
            if index > 0:
                await self._sleep(self._pace_s)
            try:
                fetched[symbol] = await self._fetch(symbol, start, end)
            except SourceRateLimited:
                raise
            except (SourceUnavailable, SourceSymbolError) as exc:
                logger.warning("yahoo delayed bars failed for %s: %s", symbol, exc)
                failed.append(symbol)
        if failed and not fetched:
            joined = ", ".join(failed)
            raise SourceUnavailable(f"Yahoo delayed bars failed for every symbol: {joined}")
        if failed:
            raise PartialBarsError(fetched, failed)
        return fetched

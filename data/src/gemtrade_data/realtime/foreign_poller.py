"""Quota-limited snapshots for exchanges outside the HOSE foreign stream."""

import asyncio
import logging
from collections.abc import Awaitable, Callable, Mapping
from typing import Protocol

import redis

from gemtrade_data.adapters.base import (
    SourceAuthError,
    SourceQuotaError,
    SourceSymbolError,
    SourceUnavailable,
)
from gemtrade_data.adapters.dnse_client import DnseClient
from gemtrade_data.contracts import ForeignFlow
from gemtrade_data.contracts._generated import Phase
from gemtrade_data.marketdata.clock import MarketClock
from gemtrade_data.realtime.dnse_budget import RequestBudget
from gemtrade_data.realtime.dnse_foreign import fetch_foreign_day
from gemtrade_data.realtime.session_hours import LivePhases

FOREIGN_POLL_INTERVAL_S = 900
# 3,600 s / 1,000 requests: spread the hourly budget instead of bursting it at each round start.
FOREIGN_POLL_PACE_S = 3.6
logger = logging.getLogger(__name__)


class ForeignWriter(Protocol):
    def write(self, flow: ForeignFlow) -> bool: ...


class ForeignPoller:
    def __init__(
        self,
        client: DnseClient,
        store: ForeignWriter,
        budget: RequestBudget,
        clock: MarketClock,
        symbols: Mapping[str, str],
        *,
        phases: LivePhases,
        interval_s: float = FOREIGN_POLL_INTERVAL_S,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._client = client
        self._store = store
        self._budget = budget
        self._clock = clock
        self._symbols = tuple(symbols.items())
        self._phases = phases
        self._interval_s = interval_s
        self._sleep = sleep
        self._next = 0

    def _continuous(self, exchange: str) -> bool:
        phase = self._phases.latest(exchange)
        return (
            phase is not None
            and phase[0] is Phase.CONT
            and self._phases.is_open(exchange, self._clock.now())
        )

    async def run_once(self) -> None:
        # Resume at the first unserved symbol. A full round can exceed an hourly window.
        for _ in range(len(self._symbols)):
            symbol, exchange = self._symbols[self._next]
            if self._continuous(exchange):
                if not self._budget.try_acquire():
                    logger.warning("foreign budget exhausted; next symbol %s", symbol)
                    return
                try:
                    await asyncio.to_thread(self._poll, symbol)
                except SourceQuotaError as exc:
                    # Not served: the next round starts again with this symbol.
                    logger.warning("foreign poll refused by source quota at %s: %s", symbol, exc)
                    return
                await self._sleep(FOREIGN_POLL_PACE_S)
            self._next = (self._next + 1) % len(self._symbols)

    def _poll(self, symbol: str) -> None:
        try:
            flow = fetch_foreign_day(self._client, symbol, self._clock.trading_date())
            if flow is not None:
                self._store.write(flow)
        except SourceQuotaError:
            raise
        except SourceAuthError as exc:
            # DNSE maps every unexpected 4xx (404, odd 400s) here; one symbol must not
            # block every symbol after it on each round.
            logger.error("foreign poll rejected for %s: %s", symbol, exc)
        except (SourceUnavailable, SourceSymbolError, redis.RedisError) as exc:
            logger.warning("foreign poll failed for %s: %s", symbol, exc)

    async def run(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            start = loop.time()
            try:
                await self.run_once()
            except SourceAuthError as exc:
                logger.error("foreign poll authentication failed: %s", exc)
            except Exception:
                # The primary tick consumer must survive a bad foreign-data round.
                logger.exception("foreign poll interrupted; retrying next round")
            await asyncio.sleep(max(0, self._interval_s - (loop.time() - start)))

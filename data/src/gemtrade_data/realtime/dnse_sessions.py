import datetime
import logging
from collections.abc import Mapping
from typing import Protocol

from gemtrade_data.adapters.base import SourceAuthError, SourceSymbolError, SourceUnavailable
from gemtrade_data.adapters.dnse_client import DnseClient
from gemtrade_data.contracts._generated import SessionEvent
from gemtrade_data.marketdata.clock import MarketClock
from gemtrade_data.realtime.dnse_budget import RequestBudget
from gemtrade_data.realtime.dnse_messages import SESSION_MARKETS, session_from_snapshot

logger = logging.getLogger(__name__)

SESSION_PATH = "/market/trading-session"
BOARD = "G1"


def _latest_event(payload: Mapping[str, object], today: datetime.date) -> SessionEvent | None:
    """The reply is `{"tradingSessions": [row, ...]}` (seen 2026-11-24, one row per group)."""
    rows = payload.get("tradingSessions")
    if not isinstance(rows, list):
        return None
    events = [e for row in rows if (e := session_from_snapshot(row, today=today)) is not None]
    return max(events, key=lambda event: event.ts, default=None)


class SessionSnapshot(Protocol):
    """Current phase per market. Blocking (HTTP); async callers run it in a thread."""

    def current_sessions(self) -> list[SessionEvent]: ...


class DnseSessionSnapshot:
    """REST `/market/trading-session` for every session group the stream subscribes."""

    def __init__(
        self, client: DnseClient, *, clock: MarketClock, budget: RequestBudget | None = None
    ) -> None:
        self._client = client
        self._clock = clock
        self._budget = budget

    def current_sessions(self) -> list[SessionEvent]:
        events: list[SessionEvent] = []
        for group in SESSION_MARKETS:
            if self._budget is not None and not self._budget.try_acquire():
                logger.warning("DNSE trading-session budget spent; phases not refreshed")
                break
            try:
                payload = self._client.get(SESSION_PATH, {"boardId": BOARD, "tscProdGrpId": group})
            except (SourceUnavailable, SourceAuthError, SourceSymbolError) as exc:
                logger.warning("DNSE trading-session for %s failed (%s)", group, exc)
                continue
            event = _latest_event(payload, self._clock.trading_date())
            if event is None:
                logger.warning("DNSE trading-session for %s unusable: %.200s", group, payload)
                continue
            events.append(event)
        return events

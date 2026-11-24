import datetime
import logging
from collections.abc import Mapping
from typing import Protocol

from gemtrade_data.adapters.dnse_client import DnseClient
from gemtrade_data.marketdata.clock import VIETNAM_TZ
from gemtrade_data.realtime.dnse_budget import RequestBudget

logger = logging.getLogger(__name__)

TRADES_PATH = "/price/{symbol}/trades"
BOARD = "G1"
PAGE_LIMIT = 1000
MAX_PAGES = 50
MS_PER_SECOND = 1000

TradeRow = Mapping[str, object]


class TradeHistory(Protocol):
    """Trades of one symbol in `[since_ms, until_ms]`, raw DNSE rows in exchange order.

    Blocking (HTTP); async callers run it in a thread.
    """

    def trades(self, symbol: str, since_ms: int, until_ms: int) -> list[TradeRow]: ...


def _vn_day_start_ms(ts_ms: int) -> int:
    local = datetime.datetime.fromtimestamp(ts_ms / MS_PER_SECOND, VIETNAM_TZ)
    midnight = local.replace(hour=0, minute=0, second=0, microsecond=0)
    return int(midnight.timestamp()) * MS_PER_SECOND


class DnseTradeHistory:
    """REST `/price/{symbol}/trades` (asc, paged). Counts against the 10,000/h trades budget,
    one request per page."""

    def __init__(
        self,
        client: DnseClient,
        *,
        budget: RequestBudget | None = None,
        share: float = 1.0,
        max_pages: int = MAX_PAGES,
    ) -> None:
        self._client = client
        self._budget = budget
        self._share = share
        self._max_pages = max_pages
        self.requests = 0

    def trades(self, symbol: str, since_ms: int, until_ms: int) -> list[TradeRow]:
        # Cumulative volume restarts every day, so a window never reaches into yesterday.
        since_ms = max(since_ms, _vn_day_start_ms(until_ms))
        path = TRADES_PATH.format(symbol=symbol)
        params: dict[str, str | int] = {
            "boardId": BOARD,
            "from": since_ms // MS_PER_SECOND,
            "to": -(-until_ms // MS_PER_SECOND),
            "limit": PAGE_LIMIT,
            "order": "asc",
        }
        rows: list[TradeRow] = []
        for _ in range(self._max_pages):
            if self._budget is not None and not self._budget.try_acquire(self._share):
                if rows:
                    logger.warning("DNSE trades budget spent mid-page for %s; partial", symbol)
                    return rows
                raise self._budget.refuse(f"trades for {symbol}")
            self.requests += 1
            payload = self._client.get(path, params)
            batch = payload.get("trades")
            page = (
                [row for row in batch if isinstance(row, dict)] if isinstance(batch, list) else []
            )
            rows.extend(page)
            token = payload.get("nextPageToken")
            if not page or not isinstance(token, str) or not token:
                return rows
            params = {**params, "nextPageToken": token}
        logger.warning(
            "DNSE trades for %s still paging after %d pages; returning %d rows, rest is lost "
            "until the nightly batch",
            symbol,
            self._max_pages,
            len(rows),
        )
        return rows

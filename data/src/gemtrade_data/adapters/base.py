from collections.abc import Sequence
from datetime import date
from typing import Protocol

from gemtrade_data.domain import DailyBar, InstrumentInfo, InstrumentKind

RawRecord = dict[str, object]


class SourceUnavailable(ConnectionError):  # noqa: N818 - name fixed by the Task 8 contract
    """Transient failure (network, HTTP 429/5xx, quota); the job may retry."""


class SourceQuotaError(SourceUnavailable):
    """The source refused for quota (HTTP 429 or a quota 403): stop the run, resume later."""


class SourceRateLimited(SourceQuotaError):  # noqa: N818 - name fixed by the Task 8 contract
    """The source rejected the request for rate limiting (HTTP 429); retry after backoff."""


class SourceAuthError(RuntimeError):
    """Credentials rejected even after a token refresh; retrying will not help."""


class SourceSymbolError(LookupError):
    """The source does not know this symbol; only that symbol fails, the run continues."""


class HistoricalSource(Protocol):
    name: str

    def list_instruments(self) -> list[InstrumentInfo]: ...

    def fetch_daily(self, symbol: str, start: date, end: date) -> list[RawRecord]: ...

    def parse_daily(
        self, symbol: str, kind: InstrumentKind, records: Sequence[RawRecord]
    ) -> list[DailyBar]: ...

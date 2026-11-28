from datetime import date
from typing import Protocol

import httpx

from gemtrade_data.contracts._generated import InternalJobResult
from gemtrade_data.db.job_runs import JobOutcome


class TradingJobsError(Exception):
    """Raised when calling the worker's internal EOD job endpoint fails."""


class TradingJobs(Protocol):
    def run(self, name: str, trading_date: date) -> InternalJobResult: ...


class HttpTradingJobs:
    def __init__(
        self,
        base_url: str,
        token: str,
        timeout_s: float = 600.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._token = token
        self._timeout_s = timeout_s
        self._transport = transport

    def run(self, name: str, trading_date: date) -> InternalJobResult:
        url = f"{self._base_url}/internal/jobs/{name}"
        try:
            with httpx.Client(timeout=self._timeout_s, transport=self._transport) as client:
                response = client.post(
                    url,
                    headers={"Authorization": f"Bearer {self._token}"},
                    json={"tradingDate": trading_date.isoformat()},
                )
        except httpx.HTTPError as exc:
            raise TradingJobsError(
                f"Failed to reach {self._base_url} for job {name}: {exc.__class__.__name__}"
            ) from exc

        if response.status_code != 200:
            raise TradingJobsError(
                f"Job {name} at {self._base_url} returned HTTP {response.status_code}"
            )
        return InternalJobResult.model_validate(response.json())


def job_outcome(result: InternalJobResult) -> JobOutcome:
    status_val = result.status.value
    if status_val not in ("success", "partial", "failed"):
        raise ValueError(f"Unexpected job status: {status_val}")
    return JobOutcome(
        status=status_val,  # type: ignore[arg-type]
        rows=result.rows,
        detail=dict(result.detail),
    )

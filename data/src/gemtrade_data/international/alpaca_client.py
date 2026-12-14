"""Async Alpaca Market Data v2 REST client (SIP delayed and IEX bars)."""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

import httpx

from gemtrade_data.adapters.base import SourceAuthError, SourceRateLimited, SourceUnavailable
from gemtrade_data.international.symbols import from_alpaca, to_alpaca

ALPACA_DATA_BASE_URL = "https://data.alpaca.markets/v2"
ALPACA_PACE_S = 0.4
MAX_SYMBOLS_PER_REQUEST = 100
DEFAULT_BARS_LIMIT = 10_000

_HTTP_UNAUTHORIZED = 401
_HTTP_FORBIDDEN = 403
_HTTP_TOO_MANY_REQUESTS = 429
_HTTP_CLIENT_ERROR = 400
_ONE = Decimal("1")

Sleep = Callable[[float], Awaitable[None]]


async def wait_or_stop(sleep: Sleep, seconds: float, stop: asyncio.Event) -> None:
    """Await `sleep(seconds)` unless `stop` is set first, cancelling the loser cleanly."""
    if stop.is_set():
        return

    async def _do_sleep() -> None:
        await sleep(seconds)

    sleep_task: asyncio.Task[None] = asyncio.create_task(_do_sleep())
    stop_task: asyncio.Task[bool] = asyncio.create_task(stop.wait())
    try:
        done, pending = await asyncio.wait(
            {sleep_task, stop_task}, return_when=asyncio.FIRST_COMPLETED
        )
        for task in pending:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        for task in done:
            if task is sleep_task:
                task.result()
    except BaseException:
        for task in (sleep_task, stop_task):
            if not task.done():
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
        raise


@dataclass(frozen=True, slots=True)
class AlpacaBar:
    """One OHLCV bar from Alpaca with prices rounded to integer cents (`price_scale = 2`)."""

    ts: datetime
    open: int
    high: int
    low: int
    close: int
    volume: int


def to_cents(value: object, scale: int = 2) -> int:
    if isinstance(value, bool) or value is None:
        raise ValueError(f"invalid price: {value!r}")
    if scale < 0:
        raise ValueError(f"invalid price scale: {scale}")
    try:
        dec = Decimal(str(value))
    except InvalidOperation as exc:
        raise ValueError(f"invalid price: {value!r}") from exc
    if not dec.is_finite():
        raise ValueError(f"non-finite price: {value!r}")
    return int(dec.scaleb(scale).quantize(_ONE, rounding=ROUND_HALF_UP))


def parse_utc(raw: object) -> datetime:
    if not isinstance(raw, str) or not raw:
        raise ValueError(f"invalid Alpaca bar timestamp: {raw!r}")
    dt = datetime.fromisoformat(raw)
    return dt.astimezone(UTC) if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


def _format_utc(dt: datetime) -> str:
    utc = dt.astimezone(UTC)
    if utc.microsecond:
        return utc.isoformat().replace("+00:00", "Z")
    return utc.strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_bar(raw: Mapping[str, Any]) -> AlpacaBar:
    volume_raw = raw.get("v")
    if isinstance(volume_raw, bool) or not isinstance(volume_raw, int | float):
        raise ValueError(f"invalid Alpaca bar volume: {volume_raw!r}")
    return AlpacaBar(
        ts=parse_utc(raw.get("t")),
        open=to_cents(raw.get("o")),
        high=to_cents(raw.get("h")),
        low=to_cents(raw.get("l")),
        close=to_cents(raw.get("c")),
        volume=int(volume_raw),
    )


def _chunked(items: Sequence[str], size: int) -> list[list[str]]:
    return [list(items[idx : idx + size]) for idx in range(0, len(items), size)]


class AlpacaClient:
    """Async REST client for Alpaca Market Data v2 `/stocks/bars`."""

    def __init__(
        self,
        http: httpx.AsyncClient,
        key_id: str,
        secret: str,
        *,
        base_url: str = ALPACA_DATA_BASE_URL,
        pace_s: float = ALPACA_PACE_S,
        sleep: Sleep = asyncio.sleep,
    ) -> None:
        if pace_s < ALPACA_PACE_S:
            raise ValueError(f"pace_s must be >= {ALPACA_PACE_S}, got {pace_s}")
        self._http = http
        self._key_id = key_id
        self._secret = secret
        self._base_url = base_url.rstrip("/")
        self._pace_s = pace_s
        self._sleep = sleep
        self._requests_sent = 0

    def _headers(self) -> dict[str, str]:
        return {
            "APCA-API-KEY-ID": self._key_id,
            "APCA-API-SECRET-KEY": self._secret,
        }

    def _redact(self, message: str) -> str:
        cleaned = message
        for token in (self._key_id, self._secret):
            if token:
                cleaned = cleaned.replace(token, "[REDACTED]")
        return cleaned

    async def _pace(self) -> None:
        if self._requests_sent > 0:
            await self._sleep(self._pace_s)
        self._requests_sent += 1

    async def _get_page(self, params: dict[str, str | int]) -> Mapping[str, Any]:
        await self._pace()
        url = f"{self._base_url}/stocks/bars"
        try:
            response = await self._http.get(url, params=params, headers=self._headers())
        except httpx.HTTPError as exc:
            raise SourceUnavailable(f"Alpaca request failed ({self._redact(str(exc))})") from exc

        status = response.status_code
        if status in (_HTTP_UNAUTHORIZED, _HTTP_FORBIDDEN):
            raise SourceAuthError(f"Alpaca rejected credentials (HTTP {status})")
        if status == _HTTP_TOO_MANY_REQUESTS:
            raise SourceRateLimited("Alpaca rate limit exceeded (HTTP 429)")
        if status >= _HTTP_CLIENT_ERROR:
            raise SourceUnavailable(f"Alpaca request failed (HTTP {status})")

        try:
            payload = response.json()
        except ValueError as exc:
            raise SourceUnavailable("Alpaca returned invalid JSON payload") from exc
        if not isinstance(payload, dict):
            raise SourceUnavailable(
                f"Alpaca returned {type(payload).__name__}, expected JSON object"
            )
        return payload

    async def bars(
        self,
        symbols: Sequence[str],
        timeframe: str,
        start: datetime,
        end: datetime,
        feed: str = "sip",
    ) -> dict[str, list[AlpacaBar]]:
        """Fetch bars for internal `.US` symbols in batches of 100, following `next_page_token`."""
        unique_symbols = list(dict.fromkeys(symbols))
        if not unique_symbols:
            return {}
        out: dict[str, list[AlpacaBar]] = {sym: [] for sym in unique_symbols}
        start_utc = start.astimezone(UTC)
        end_utc = end.astimezone(UTC)
        if start_utc > end_utc:
            return out

        for batch in _chunked(unique_symbols, MAX_SYMBOLS_PER_REQUEST):
            alpaca_symbols = ",".join(to_alpaca(sym) for sym in batch)
            page_token: str | None = None
            while True:
                params: dict[str, str | int] = {
                    "symbols": alpaca_symbols,
                    "timeframe": timeframe,
                    "start": _format_utc(start_utc),
                    "end": _format_utc(end_utc),
                    "feed": feed,
                    "limit": DEFAULT_BARS_LIMIT,
                }
                if page_token is not None:
                    params["page_token"] = page_token
                payload = await self._get_page(params)
                bars_map = payload.get("bars") or {}
                if not isinstance(bars_map, Mapping):
                    raise SourceUnavailable("Alpaca returned invalid 'bars' field")
                for raw_sym, raw_bars in bars_map.items():
                    if not isinstance(raw_bars, list):
                        raise SourceUnavailable("Alpaca returned non-list bars for symbol")
                    internal_sym = from_alpaca(str(raw_sym))
                    target = out.setdefault(internal_sym, [])
                    try:
                        target.extend(parse_bar(item) for item in raw_bars)
                    except (TypeError, ValueError) as exc:
                        raise SourceUnavailable(
                            f"Alpaca returned malformed bar for {internal_sym}: {exc}"
                        ) from exc
                next_token = payload.get("next_page_token")
                if not next_token:
                    break
                page_token = str(next_token)
        return out

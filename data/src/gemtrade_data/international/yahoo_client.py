"""Sync and async HTTP clients + parser for Yahoo Finance v8 `/v8/finance/chart`."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from gemtrade_data.adapters.base import SourceRateLimited, SourceSymbolError, SourceUnavailable
from gemtrade_data.international.alpaca_client import to_cents

YAHOO_CHART_BASE_URL = "https://query1.finance.yahoo.com/v8/finance/chart"
YAHOO_USER_AGENT = "GemTradeData/1.0"
YAHOO_PACE_S = 1.0

_HTTP_NOT_FOUND = 404
_HTTP_TOO_MANY_REQUESTS = 429
_HTTP_CLIENT_ERROR = 400
_PENCE_CURRENCY = "GBp"


@dataclass(frozen=True, slots=True)
class YahooBar:
    """One OHLCV bar parsed from Yahoo chart with prices in integer minor units."""

    ts: datetime
    trading_date: date
    open: int
    high: int
    low: int
    close: int
    volume: int


@dataclass(frozen=True, slots=True)
class YahooClosePoint:
    """One non-null close point with exact Decimal price (used for FX rates)."""

    ts: datetime
    close: Decimal


@dataclass(frozen=True, slots=True)
class YahooDividend:
    """Cash dividend event returned when `events=div,splits` is requested."""

    ts: datetime
    ex_date: date
    amount: Decimal


@dataclass(frozen=True, slots=True)
class YahooSplit:
    """Stock split event returned when `events=div,splits` is requested."""

    ts: datetime
    ex_date: date
    numerator: Decimal
    denominator: Decimal
    split_ratio: str


@dataclass(frozen=True, slots=True)
class YahooChart:
    """Parsed `/v8/finance/chart/{symbol}` payload."""

    symbol: str
    currency: str | None
    exchange_timezone: str
    instrument_type: str | None
    data_granularity: str | None
    bars: tuple[YahooBar, ...]
    closes: tuple[YahooClosePoint, ...]
    dividends: tuple[YahooDividend, ...]
    splits: tuple[YahooSplit, ...]

    @property
    def is_pence(self) -> bool:
        """True when Yahoo quotes the instrument in pence (`GBp`, e.g. LSE)."""
        return self.currency == _PENCE_CURRENCY

    def last_non_null_close(self) -> YahooClosePoint | None:
        """Return the latest bar with a non-null close, or None if all closes are null."""
        return self.closes[-1] if self.closes else None


def _resolve_tz(name: object) -> tuple[str, ZoneInfo | Any]:
    tz_name = str(name) if isinstance(name, str) and name.strip() else "UTC"
    try:
        return tz_name, ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        return "UTC", UTC


def _to_decimal(value: object, label: str) -> Decimal:
    if isinstance(value, bool) or value is None:
        raise ValueError(f"invalid Yahoo {label}: {value!r}")
    try:
        dec = Decimal(str(value))
    except InvalidOperation as exc:
        raise ValueError(f"invalid Yahoo {label}: {value!r}") from exc
    if not dec.is_finite():
        raise ValueError(f"non-finite Yahoo {label}: {value!r}")
    return dec


def _at_index(seq: Sequence[object], idx: int) -> object:
    return seq[idx] if idx < len(seq) else None


def _parse_dividends(raw_events: Mapping[str, Any], tz: Any) -> tuple[YahooDividend, ...]:
    raw_divs = raw_events.get("dividends")
    if not isinstance(raw_divs, Mapping):
        return ()
    items: list[YahooDividend] = []
    for entry in raw_divs.values():
        if not isinstance(entry, Mapping):
            continue
        raw_ts = entry.get("date")
        if isinstance(raw_ts, bool) or not isinstance(raw_ts, int | float):
            continue
        ts_utc = datetime.fromtimestamp(float(raw_ts), tz=UTC)
        ex_day = ts_utc.astimezone(tz).date()
        amount = _to_decimal(entry.get("amount"), "dividend amount")
        items.append(YahooDividend(ts=ts_utc, ex_date=ex_day, amount=amount))
    items.sort(key=lambda d: d.ts)
    return tuple(items)


def _parse_splits(raw_events: Mapping[str, Any], tz: Any) -> tuple[YahooSplit, ...]:
    raw_splits = raw_events.get("splits")
    if not isinstance(raw_splits, Mapping):
        return ()
    items: list[YahooSplit] = []
    for entry in raw_splits.values():
        if not isinstance(entry, Mapping):
            continue
        raw_ts = entry.get("date")
        if isinstance(raw_ts, bool) or not isinstance(raw_ts, int | float):
            continue
        ts_utc = datetime.fromtimestamp(float(raw_ts), tz=UTC)
        ex_day = ts_utc.astimezone(tz).date()
        numerator = _to_decimal(entry.get("numerator"), "split numerator")
        denominator = _to_decimal(entry.get("denominator"), "split denominator")
        ratio = str(entry.get("splitRatio") or f"{numerator}:{denominator}")
        items.append(
            YahooSplit(
                ts=ts_utc,
                ex_date=ex_day,
                numerator=numerator,
                denominator=denominator,
                split_ratio=ratio,
            )
        )
    items.sort(key=lambda s: s.ts)
    return tuple(items)


def parse_chart(payload: Mapping[str, Any], *, price_scale: int = 2) -> YahooChart:
    """Parse a raw Yahoo Finance v8 chart JSON dict into a `YahooChart`."""
    chart_obj = payload.get("chart")
    if not isinstance(chart_obj, Mapping):
        raise ValueError("Yahoo payload missing 'chart' object")
    error_obj = chart_obj.get("error")
    if isinstance(error_obj, Mapping):
        code = str(error_obj.get("code") or "Unknown")
        desc = str(error_obj.get("description") or "")
        if "not found" in code.lower() or "not found" in desc.lower():
            raise SourceSymbolError(f"Yahoo symbol not found: {code} ({desc})")
        raise SourceUnavailable(f"Yahoo chart error: {code} ({desc})")
    results = chart_obj.get("result")
    if not isinstance(results, list) or not results or not isinstance(results[0], Mapping):
        raise SourceSymbolError("Yahoo chart returned empty result")

    result = results[0]
    meta = result.get("meta")
    if not isinstance(meta, Mapping):
        raise ValueError("Yahoo chart result missing 'meta'")

    tz_name, tz_info = _resolve_tz(meta.get("exchangeTimezoneName"))
    raw_currency = meta.get("currency")
    currency = str(raw_currency) if isinstance(raw_currency, str) and raw_currency else None
    raw_inst_type = meta.get("instrumentType")
    instrument_type = str(raw_inst_type) if isinstance(raw_inst_type, str) else None
    raw_gran = meta.get("dataGranularity")
    data_granularity = str(raw_gran) if isinstance(raw_gran, str) else None

    timestamps = result.get("timestamp") or []
    if not isinstance(timestamps, list):
        raise ValueError("Yahoo chart 'timestamp' must be a list")

    indicators = result.get("indicators") or {}
    quotes_list = indicators.get("quote") if isinstance(indicators, Mapping) else None
    quote = quotes_list[0] if isinstance(quotes_list, list) and quotes_list else {}
    if not isinstance(quote, Mapping):
        quote = {}

    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    parsed_bars: list[YahooBar] = []
    parsed_closes: list[YahooClosePoint] = []
    for idx, raw_ts in enumerate(timestamps):
        if isinstance(raw_ts, bool) or not isinstance(raw_ts, int | float):
            continue
        close_raw = _at_index(closes, idx)
        if close_raw is None:
            continue
        ts_utc = datetime.fromtimestamp(float(raw_ts), tz=UTC)
        close_dec = _to_decimal(close_raw, "close")
        parsed_closes.append(YahooClosePoint(ts=ts_utc, close=close_dec))

        open_raw = _at_index(opens, idx)
        high_raw = _at_index(highs, idx)
        low_raw = _at_index(lows, idx)
        if open_raw is None or high_raw is None or low_raw is None:
            continue
        vol_raw = _at_index(volumes, idx)
        volume = (
            int(vol_raw)
            if isinstance(vol_raw, int | float) and not isinstance(vol_raw, bool)
            else 0
        )
        parsed_bars.append(
            YahooBar(
                ts=ts_utc,
                trading_date=ts_utc.astimezone(tz_info).date(),
                open=to_cents(open_raw, scale=price_scale),
                high=to_cents(high_raw, scale=price_scale),
                low=to_cents(low_raw, scale=price_scale),
                close=to_cents(close_raw, scale=price_scale),
                volume=max(0, volume),
            )
        )

    raw_events = result.get("events")
    events_map = raw_events if isinstance(raw_events, Mapping) else {}
    return YahooChart(
        symbol=str(meta.get("symbol") or ""),
        currency=currency,
        exchange_timezone=tz_name,
        instrument_type=instrument_type,
        data_granularity=data_granularity,
        bars=tuple(parsed_bars),
        closes=tuple(parsed_closes),
        dividends=_parse_dividends(events_map, tz_info),
        splits=_parse_splits(events_map, tz_info),
    )


def _to_epoch_start(value: date | datetime) -> int:
    if isinstance(value, datetime):
        return int(value.astimezone(UTC).timestamp())
    return int(datetime.combine(value, time(0, 0), tzinfo=UTC).timestamp())


def _to_epoch_end(value: date | datetime) -> int:
    if isinstance(value, datetime):
        return int(value.astimezone(UTC).timestamp())
    # Include the full UTC day (plus US afternoon close in UTC) by advancing one day.
    end_dt = datetime.combine(value + timedelta(days=1), time(23, 59, 59), tzinfo=UTC)
    return int(end_dt.timestamp())


def _build_chart_request(
    base_url: str,
    symbol: str,
    *,
    interval: str,
    range_str: str | None,
    start: date | datetime | None,
    end: date | datetime | None,
    events: str | None,
) -> tuple[str, dict[str, str | int]]:
    encoded_sym = quote(symbol, safe="")
    url = f"{base_url.rstrip('/')}/{encoded_sym}"
    params: dict[str, str | int] = {"interval": interval, "includePrePost": "false"}
    if start is not None and end is not None:
        params["period1"] = _to_epoch_start(start)
        params["period2"] = _to_epoch_end(end)
    elif range_str is not None:
        params["range"] = range_str
    else:
        params["range"] = "5d"
    if events:
        params["events"] = events
    return url, params


def _decode_chart_response(
    symbol: str, response: httpx.Response, *, price_scale: int
) -> YahooChart:
    status = response.status_code
    if status == _HTTP_TOO_MANY_REQUESTS:
        raise SourceRateLimited(f"Yahoo Finance rate limited for {symbol} (HTTP 429)")
    if status == _HTTP_NOT_FOUND:
        raise SourceSymbolError(f"Yahoo Finance symbol not found: {symbol} (HTTP 404)")
    if status >= _HTTP_CLIENT_ERROR:
        raise SourceUnavailable(f"Yahoo Finance request failed for {symbol} (HTTP {status})")
    try:
        payload = response.json()
    except ValueError as exc:
        raise SourceUnavailable(f"Yahoo Finance returned invalid JSON for {symbol}") from exc
    if not isinstance(payload, Mapping):
        raise SourceUnavailable(f"Yahoo Finance returned non-object JSON for {symbol}")
    try:
        return parse_chart(payload, price_scale=price_scale)
    except (SourceSymbolError, SourceUnavailable):
        raise
    except (TypeError, ValueError) as exc:
        raise SourceUnavailable(f"Yahoo Finance malformed payload for {symbol}: {exc}") from exc


class YahooClient:
    """Synchronous HTTP client for Yahoo Finance `/v8/finance/chart/{symbol}`."""

    def __init__(
        self,
        http: httpx.Client | None = None,
        *,
        base_url: str = YAHOO_CHART_BASE_URL,
        user_agent: str = YAHOO_USER_AGENT,
        transport: httpx.BaseTransport | None = None,
        timeout: float = 20.0,
    ) -> None:
        self._owns_http = http is None
        self._http = http or httpx.Client(timeout=timeout, transport=transport)
        self._base_url = base_url
        self._headers = {"User-Agent": user_agent}

    def close(self) -> None:
        if self._owns_http:
            self._http.close()

    def __enter__(self) -> YahooClient:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def chart(
        self,
        symbol: str,
        *,
        interval: str = "1d",
        range_str: str | None = None,
        start: date | datetime | None = None,
        end: date | datetime | None = None,
        events: str | None = None,
        price_scale: int = 2,
    ) -> YahooChart:
        """Fetch and parse Yahoo chart bars/events for one Yahoo ticker."""
        url, params = _build_chart_request(
            self._base_url,
            symbol,
            interval=interval,
            range_str=range_str,
            start=start,
            end=end,
            events=events,
        )
        try:
            response = self._http.get(url, params=params, headers=self._headers)
        except httpx.HTTPError as exc:
            raise SourceUnavailable(f"Yahoo Finance request failed for {symbol}: {exc}") from exc
        return _decode_chart_response(symbol, response, price_scale=price_scale)


class AsyncYahooClient:
    """Async HTTP client for Yahoo Finance `/v8/finance/chart/{symbol}`."""

    def __init__(
        self,
        http: httpx.AsyncClient,
        *,
        base_url: str = YAHOO_CHART_BASE_URL,
        user_agent: str = YAHOO_USER_AGENT,
    ) -> None:
        self._http = http
        self._base_url = base_url
        self._headers = {"User-Agent": user_agent}

    async def chart(
        self,
        symbol: str,
        *,
        interval: str = "1d",
        range_str: str | None = None,
        start: date | datetime | None = None,
        end: date | datetime | None = None,
        events: str | None = None,
        price_scale: int = 2,
    ) -> YahooChart:
        """Fetch and parse Yahoo chart bars/events asynchronously for one Yahoo ticker."""
        url, params = _build_chart_request(
            self._base_url,
            symbol,
            interval=interval,
            range_str=range_str,
            start=start,
            end=end,
            events=events,
        )
        try:
            response = await self._http.get(url, params=params, headers=self._headers)
        except httpx.HTTPError as exc:
            raise SourceUnavailable(f"Yahoo Finance request failed for {symbol}: {exc}") from exc
        return _decode_chart_response(symbol, response, price_scale=price_scale)

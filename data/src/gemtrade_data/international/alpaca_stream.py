"""Alpaca IEX WebSocket realtime stream for the 30 `US_REALTIME` symbols (F-31, BR-173..176)."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import random
from collections.abc import Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal, Protocol
from zoneinfo import ZoneInfo

import psycopg
import redis
import websockets
from websockets.exceptions import ConnectionClosed, InvalidStatus

from gemtrade_data.adapters.base import SourceAuthError, SourceRateLimited, SourceUnavailable
from gemtrade_data.contracts._generated import Session, Side, Tick
from gemtrade_data.international.alpaca_client import (
    MAX_SYMBOLS_PER_REQUEST,
    AlpacaBar,
    Sleep,
    parse_bar,
    parse_utc,
    to_cents,
    wait_or_stop,
)
from gemtrade_data.international.freshness import Freshness
from gemtrade_data.international.symbols import from_alpaca, to_alpaca
from gemtrade_data.marketdata.backoff import backoff_delays
from gemtrade_data.marketdata.bus import BusFullError
from gemtrade_data.realtime.bar_builder import Bar1m
from gemtrade_data.realtime.bars_repo import (
    BARS_STREAM,
    BARS_STREAM_MAXLEN,
    JSON_FIELD,
    Bar1mRow,
    bar_channel,
    bar_event,
    upsert_bars_1m,
    upsert_latest_prices,
)
from gemtrade_data.realtime.coalescer import Coalescer
from gemtrade_data.realtime.quote_book import QuoteBook

logger = logging.getLogger(__name__)

ALPACA_IEX_STREAM_URL = "wss://stream.data.alpaca.markets/v2/iex"
COALESCE_INTERVAL_MS = 1_000
STREAM_HANDSHAKE_TIMEOUT_S = 15.0
STREAM_BACKOFF_CAP_S = 60.0
MAX_406_RETRIES = 1
MS_PER_SECOND = 1_000

_AUTH_ERROR_CODES = frozenset({401, 403})
_LIMIT_ERROR_CODE = 406

_LAST_1M_BAR_TIMES_SQL = """
SELECT symbol, max(ts)
FROM ohlcv_1m
WHERE symbol = ANY(%s)
GROUP BY symbol
"""

Connect = Callable[[str], AbstractAsyncContextManager[Any]]
StreamOutcome = Literal["auth_failed", "limit_fallback", "stopped"]
US_TZ = ZoneInfo("America/New_York")


class AlpacaBarClient(Protocol):
    async def bars(
        self,
        symbols: Sequence[str],
        timeframe: str,
        start: datetime,
        end: datetime,
        feed: str = "sip",
    ) -> dict[str, list[AlpacaBar]]: ...


class RealtimeBarsStore(Protocol):
    def last_1m_bar_times(self, symbols: Sequence[str]) -> dict[str, datetime]: ...

    def upsert_bars_1m(self, rows: Sequence[Bar1mRow]) -> None: ...


class PgRealtimeBarsStore:
    """Postgres persistence for 1m IEX bars (`ohlcv_1m` and `latest_prices`).

    Accepts either an existing `conn` (test fixtures) or a `connect` factory
    (long-lived daemons using `autocommit=True` so `conn.transaction()` commits).
    """

    def __init__(
        self,
        conn: psycopg.Connection | None = None,
        *,
        connect: Callable[[], psycopg.Connection] | None = None,
    ) -> None:
        if conn is None and connect is None:
            raise ValueError("PgRealtimeBarsStore requires either `conn` or `connect`")
        self._conn = conn
        self._connect = connect

    def _connection(self) -> psycopg.Connection:
        if self._connect is not None and (
            self._conn is None or self._conn.closed or self._conn.broken
        ):
            self._conn = self._connect()
        assert self._conn is not None
        return self._conn

    def close(self) -> None:
        if self._connect is not None and self._conn is not None and not self._conn.closed:
            self._conn.close()
            self._conn = None

    def last_1m_bar_times(self, symbols: Sequence[str]) -> dict[str, datetime]:
        unique = list(dict.fromkeys(symbols))
        if not unique:
            return {}
        rows = self._connection().execute(_LAST_1M_BAR_TIMES_SQL, (unique,)).fetchall()
        return {str(sym): ts.astimezone(UTC) for sym, ts in rows}

    def upsert_bars_1m(self, rows: Sequence[Bar1mRow]) -> None:
        if not rows:
            return
        conn = self._connection()
        with conn.transaction():
            upsert_bars_1m(conn, rows)
            upsert_latest_prices(conn, rows)


@dataclass(frozen=True, slots=True)
class AlpacaStreamOptions:
    url: str = ALPACA_IEX_STREAM_URL
    coalesce_interval_ms: int = COALESCE_INTERVAL_MS
    handshake_timeout_s: float = STREAM_HANDSHAKE_TIMEOUT_S
    backoff_cap_s: float = STREAM_BACKOFF_CAP_S
    healthy_reset_s: float = 60.0
    max_406_retries: int = MAX_406_RETRIES
    bars_stream: str = BARS_STREAM
    bars_stream_maxlen: int = BARS_STREAM_MAXLEN
    approximate_trim: bool = True


class _StreamAuthError(SourceAuthError):
    pass


class _StreamLimitError(ConnectionError):
    pass


class _StreamProtocolError(ConnectionError):
    pass


def _to_ms(moment: datetime) -> int:
    return int(moment.astimezone(UTC).timestamp() * MS_PER_SECOND)


def _decode_frames(raw: object) -> list[Mapping[str, Any]]:
    text = raw.decode("utf-8") if isinstance(raw, bytes | bytearray) else str(raw)
    payload = json.loads(text)
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, Mapping)]
    if isinstance(payload, Mapping):
        return [payload]
    raise _StreamProtocolError(f"unexpected Alpaca WS payload type {type(payload).__name__}")


def _raise_if_oom(exc: redis.ResponseError, stream: str) -> None:
    if str(exc).upper().startswith("OOM"):
        raise BusFullError(
            "Valkey refused the write: maxmemory reached (noeviction). "
            f"Trim the stream with `XTRIM {stream} MAXLEN 0` or raise maxmemory."
        ) from exc


def publish_1m_bars(
    valkey: redis.Redis,
    rows: Sequence[Bar1mRow],
    *,
    stream: str = BARS_STREAM,
    maxlen: int = BARS_STREAM_MAXLEN,
    approximate: bool = True,
) -> None:
    """Write closed 1m bars to the matcher stream, `bar1m:{sym}` and the `bar:{sym}:1m` channel.

    Shared by the live IEX stream and the `replay-us` demo so both emit identical payloads.
    """
    pipe = valkey.pipeline(transaction=True)
    for row in rows:
        bar_1m = Bar1m(_to_ms(row.ts), row.open, row.high, row.low, row.close, row.volume)
        payload = bar_event(row.symbol, bar_1m, closed=True).model_dump_json()
        pipe.xadd(
            stream,
            {
                "v": "1",
                "sym": row.symbol,
                "b": json.dumps(list(bar_1m.as_tuple())),
                "closed": "true",
            },
            maxlen=maxlen,
            approximate=approximate,
        )
        pipe.hset(f"bar1m:{row.symbol}", JSON_FIELD, payload)
        pipe.publish(bar_channel(row.symbol), payload)
    try:
        pipe.execute()
    except redis.ResponseError as exc:
        _raise_if_oom(exc, stream)
        raise


def _default_connect(url: str) -> AbstractAsyncContextManager[Any]:
    return websockets.connect(url)


class AlpacaIexStream:
    """Manages Alpaca IEX WebSocket auth, 1m bar persistence, 1s quote coalescing, and fallback."""

    def __init__(
        self,
        key_id: str,
        secret: str,
        *,
        symbols: Sequence[str],
        rest_client: AlpacaBarClient,
        store: RealtimeBarsStore,
        freshness: Freshness,
        valkey: redis.Redis,
        active_delayed_symbols: set[str] | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        connect: Connect = _default_connect,
        sleep: Sleep = asyncio.sleep,
        rng: random.Random | None = None,
        options: AlpacaStreamOptions | None = None,
        session_open_lookup: Callable[[datetime], datetime | None] | None = None,
    ) -> None:
        self._key_id = key_id
        self._secret = secret
        self._symbols = list(dict.fromkeys(symbols))
        self._rest_client = rest_client
        self._store = store
        self._freshness = freshness
        self._valkey = valkey
        self.active_delayed_symbols: set[str] = (
            active_delayed_symbols if active_delayed_symbols is not None else set(self._symbols)
        )
        self._clock = clock
        self._connect = connect
        self._sleep = sleep
        self._rng = rng or random.Random()
        self._options = options or AlpacaStreamOptions()
        self._session_open_lookup = session_open_lookup
        self._coalescer = Coalescer(min_interval_ms=self._options.coalesce_interval_ms)
        self._quotes = QuoteBook(session_of=lambda _sym: Session.CONT)
        self._quote_trading_date: date | None = None
        self._last_as_of: dict[str, datetime] = {}
        self._pending_trade_as_of: dict[str, datetime] = {}
        self._was_connected = False
        self._err_406_retries = 0
        self._in_session_cache: tuple[datetime, bool] | None = None

    def _redact(self, text: str) -> str:
        cleaned = text
        for secret_part in (self._key_id, self._secret):
            if secret_part:
                cleaned = cleaned.replace(secret_part, "[REDACTED]")
        return cleaned

    def _mark_delayed(self) -> None:
        self.active_delayed_symbols.update(self._symbols)
        try:
            self._freshness.mark_delayed(self._symbols)
        except redis.RedisError as exc:
            # The delayed poller already covers the symbols; the class is fixed on the next poll.
            logger.warning("could not mark US realtime symbols delayed in Valkey: %r", exc)

    def _mark_realtime(self, sym: str, as_of: datetime, now_utc: datetime) -> None:
        as_of_utc = as_of.astimezone(UTC)
        prev = self._last_as_of.get(sym)
        effective = as_of_utc if prev is None or as_of_utc > prev else prev
        self._last_as_of[sym] = effective
        self._freshness.mark_success(sym, "realtime", effective, at=now_utc)

    async def run(self, stop_event: asyncio.Event | None = None) -> StreamOutcome:
        """Run the Alpaca IEX stream until stopped, auth fails (401/403), or 406 retries exhaust."""
        stop = stop_event or asyncio.Event()
        delays = backoff_delays(cap=self._options.backoff_cap_s, rng=self._rng)
        self._err_406_retries = 0

        while not stop.is_set():
            started_mono = asyncio.get_running_loop().time()
            try:
                await self._run_connection(stop)
                if stop.is_set():
                    return "stopped"
                # Stream ended cleanly without stop_event (EOF): treat as disconnect and reconnect.
                self._mark_delayed()
                if (
                    asyncio.get_running_loop().time() - started_mono
                    >= self._options.healthy_reset_s
                ):
                    delays = backoff_delays(cap=self._options.backoff_cap_s, rng=self._rng)
                await wait_or_stop(self._sleep, next(delays), stop)
            except InvalidStatus as exc:
                status = exc.response.status_code
                if status in _AUTH_ERROR_CODES:
                    logger.error(
                        "Alpaca stream HTTP auth failed (%d); check ALPACA_API_KEY", status
                    )
                    self._mark_delayed()
                    return "auth_failed"
                logger.warning("Alpaca stream rejected HTTP handshake (%d)", status)
                self._mark_delayed()
                await wait_or_stop(self._sleep, next(delays), stop)
            except (_StreamAuthError, SourceAuthError):
                logger.error("Alpaca stream authentication failed; check ALPACA_API_KEY")
                self._mark_delayed()
                return "auth_failed"
            except _StreamLimitError:
                self._mark_delayed()
                if self._err_406_retries < self._options.max_406_retries:
                    self._err_406_retries += 1
                    logger.warning(
                        "Alpaca stream connection limit exceeded (406); retrying once after backoff"
                    )
                    await wait_or_stop(self._sleep, next(delays), stop)
                    continue
                logger.warning(
                    "Alpaca stream connection limit exceeded (406) after retry; "
                    "switching to delayed fallback"
                )
                return "limit_fallback"
            except asyncio.CancelledError:
                self._flush_quotes(force=True)
                raise
            except (ConnectionClosed, OSError, TimeoutError, ConnectionError, EOFError) as exc:
                logger.warning(
                    "Alpaca stream disconnected (%s); marking symbols delayed",
                    self._redact(repr(exc)),
                )
                self._mark_delayed()
                if (
                    asyncio.get_running_loop().time() - started_mono
                    >= self._options.healthy_reset_s
                ):
                    delays = backoff_delays(cap=self._options.backoff_cap_s, rng=self._rng)
                await wait_or_stop(self._sleep, next(delays), stop)
            except Exception as exc:
                # B1: a bad frame, a DB or Valkey error, or a dead quote flusher must not end the
                # stream for the life of the process. Leaving `_run_connection` closed the socket,
                # so the reconnect respects the free plan's one-connection limit.
                logger.error(
                    "Alpaca stream failed (%s); marking symbols delayed and reconnecting",
                    self._redact(f"{type(exc).__name__}: {exc}"),
                )
                self._mark_delayed()
                await wait_or_stop(self._sleep, next(delays), stop)
        return "stopped"

    async def _run_connection(self, stop: asyncio.Event) -> None:
        async with self._connect(self._options.url) as socket:
            await self._authenticate(socket)
            if self._was_connected or self._session_open_lookup is not None:
                await self._backfill_missing_1m()
            await self._subscribe(socket)
            self._was_connected = True
            self.active_delayed_symbols.difference_update(self._symbols)
            await self._pump(socket, stop)

    async def _authenticate(self, socket: Any) -> None:
        await socket.send(
            json.dumps({"action": "auth", "key": self._key_id, "secret": self._secret})
        )
        while True:
            raw = await asyncio.wait_for(socket.recv(), timeout=self._options.handshake_timeout_s)
            for item in _decode_frames(raw):
                msg_type = item.get("T")
                if msg_type == "success" and item.get("msg") == "authenticated":
                    return
                if msg_type == "success" and item.get("msg") == "connected":
                    continue
                if msg_type == "error":
                    self._raise_protocol_error(item)

    async def _subscribe(self, socket: Any) -> None:
        alpaca_symbols = [to_alpaca(sym) for sym in self._symbols]
        await socket.send(
            json.dumps({"action": "subscribe", "trades": alpaca_symbols, "bars": alpaca_symbols})
        )

    def _raise_protocol_error(self, item: Mapping[str, Any]) -> None:
        code = item.get("code")
        msg = self._redact(str(item.get("msg", "")))
        if code in _AUTH_ERROR_CODES:
            raise _StreamAuthError(f"Alpaca WS auth error ({code})")
        if code == _LIMIT_ERROR_CODE:
            raise _StreamLimitError(f"Alpaca WS connection limit exceeded (406): {msg}")
        raise _StreamProtocolError(f"Alpaca WS error ({code}): {msg}")

    async def _backfill_missing_1m(self) -> None:
        if not self._symbols:
            return
        now_utc = self._clock().astimezone(UTC)
        session_open = self._session_open_lookup(now_utc) if self._session_open_lookup else None
        if self._session_open_lookup is not None and session_open is None:
            return
        session_open_utc = session_open.astimezone(UTC) if session_open is not None else None
        last_bars = self._store.last_1m_bar_times(self._symbols)
        by_start: dict[datetime, list[str]] = {}
        for sym in self._symbols:
            if sym in last_bars:
                candidate = last_bars[sym] + timedelta(minutes=1)
                start = max(candidate, session_open_utc) if session_open_utc else candidate
            elif session_open_utc is not None:
                start = session_open_utc
            else:
                continue
            if start <= now_utc:
                by_start.setdefault(start, []).append(sym)

        for start_ts in sorted(by_start):
            group = by_start[start_ts]
            for idx in range(0, len(group), MAX_SYMBOLS_PER_REQUEST):
                batch = group[idx : idx + MAX_SYMBOLS_PER_REQUEST]
                try:
                    fetched = await self._rest_client.bars(
                        batch, "1Min", start_ts, now_utc, feed="iex"
                    )
                except SourceAuthError:
                    raise
                except (SourceRateLimited, SourceUnavailable, OSError) as exc:
                    logger.warning(
                        "Alpaca 1Min reconnect backfill failed (%d symbols): %s",
                        len(batch),
                        self._redact(str(exc)),
                    )
                    continue
                rows: list[Bar1mRow] = []
                for sym in batch:
                    for bar in sorted(fetched.get(sym, ()), key=lambda b: b.ts):
                        bar_ts = bar.ts.astimezone(UTC)
                        # Only completed 1m bars belong in closed `ohlcv_1m` / `md:bars:1m`.
                        if (
                            start_ts <= bar_ts
                            and bar_ts + timedelta(minutes=1) <= now_utc
                            and self._bar_in_session(bar_ts)
                        ):
                            rows.append(
                                Bar1mRow(
                                    sym,
                                    bar_ts,
                                    bar.open,
                                    bar.high,
                                    bar.low,
                                    bar.close,
                                    bar.volume,
                                )
                            )
                if rows:
                    self._store.upsert_bars_1m(rows)
                    self._publish_1m_bars(rows, now_utc)

    async def _pump(self, socket: Any, stop: asyncio.Event) -> None:
        flush_task = asyncio.create_task(self._flush_loop(stop))
        try:
            while not stop.is_set():
                recv_task: asyncio.Task[Any] = asyncio.create_task(socket.recv())
                stop_task: asyncio.Task[bool] = asyncio.create_task(stop.wait())
                done, pending = await asyncio.wait(
                    {recv_task, stop_task, flush_task}, return_when=asyncio.FIRST_COMPLETED
                )
                for task in pending - {flush_task}:
                    task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await task
                if flush_task in done:
                    # The flusher only returns once `stop` is set; an error ends the connection
                    # so `run` reconnects with a fresh flusher (B1).
                    flush_task.result()
                if recv_task not in done:
                    break
                try:
                    raw = recv_task.result()
                except EOFError:
                    break
                self._process_payload(raw)
        finally:
            if not flush_task.done():
                flush_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await flush_task
            self._flush_quotes(force=True)

    async def _flush_loop(self, stop: asyncio.Event) -> None:
        interval_s = self._options.coalesce_interval_ms / MS_PER_SECOND
        while not stop.is_set():
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=interval_s)
            if not stop.is_set():
                self._flush_quotes(force=False)

    def _process_payload(self, raw: object) -> None:
        now_utc = self._clock().astimezone(UTC)
        for item in _decode_frames(raw):
            msg_type = item.get("T")
            if msg_type == "b":
                self._err_406_retries = 0
                self._handle_bar(item, now_utc)
            elif msg_type == "t":
                self._err_406_retries = 0
                self._handle_trade(item, now_utc)
            elif msg_type == "error":
                self._raise_protocol_error(item)
            elif msg_type in ("success", "subscription"):
                if msg_type == "subscription":
                    self._err_406_retries = 0
                logger.debug("Alpaca WS control frame: %s", item.get("T"))

    def _bar_in_session(self, bar_start: datetime) -> bool:
        """True when the bar starts inside a `trading_calendar` market `us` session (B2, R17).

        Without a session lookup (unit tests) every bar is kept. One lookup per bar minute: the
        30 symbols' bars of a minute arrive together.
        """
        if self._session_open_lookup is None:
            return True
        start_utc = bar_start.astimezone(UTC)
        cached = self._in_session_cache
        if cached is not None and cached[0] == start_utc:
            return cached[1]
        in_session = self._session_open_lookup(start_utc) is not None
        self._in_session_cache = (start_utc, in_session)
        return in_session

    def _handle_bar(self, item: Mapping[str, Any], now_utc: datetime) -> None:
        sym = from_alpaca(str(item["S"]))
        bar = parse_bar(item)
        if not self._bar_in_session(bar.ts):
            logger.debug("dropping %s IEX bar %s outside the regular session", sym, bar.ts)
            return
        row = Bar1mRow(sym, bar.ts, bar.open, bar.high, bar.low, bar.close, bar.volume)
        self._store.upsert_bars_1m([row])
        self._publish_1m_bars([row], now_utc)

    def _publish_1m_bars(self, rows: Sequence[Bar1mRow], now_utc: datetime) -> None:
        if not rows:
            return
        publish_1m_bars(
            self._valkey,
            rows,
            stream=self._options.bars_stream,
            maxlen=self._options.bars_stream_maxlen,
            approximate=self._options.approximate_trim,
        )
        for row in rows:
            self._mark_realtime(row.symbol, row.ts + timedelta(minutes=1), now_utc)

    def _handle_trade(self, item: Mapping[str, Any], now_utc: datetime) -> None:
        sym = from_alpaca(str(item["S"]))
        px = to_cents(item.get("p"))
        size_raw = item.get("s")
        if isinstance(size_raw, bool) or not isinstance(size_raw, int | float):
            raise ValueError(f"invalid Alpaca trade size: {size_raw!r}")
        trade_ts = parse_utc(item.get("t"))
        trade_day = trade_ts.astimezone(US_TZ).date()
        if self._quote_trading_date is not None and trade_day < self._quote_trading_date:
            return
        if self._quote_trading_date is None or trade_day > self._quote_trading_date:
            if self._quote_trading_date is not None:
                self._flush_quotes(force=True)
                self._coalescer = Coalescer(min_interval_ms=self._options.coalesce_interval_ms)
            self._quotes.start_day({})
            self._quote_trading_date = trade_day
        trade_ms = _to_ms(trade_ts)
        tick = Tick(
            v=1,
            src="alpaca",
            sym=sym,
            ts=trade_ms,
            px=px,
            vol=int(size_raw),
            side=Side.U,
            seq=None,
        )
        quote = self._quotes.apply(tick)
        self._coalescer.offer(f"q:{sym}", quote.model_dump_json(), _to_ms(now_utc))
        prev_ts = self._pending_trade_as_of.get(sym)
        if prev_ts is None or trade_ts > prev_ts:
            self._pending_trade_as_of[sym] = trade_ts

    def _flush_quotes(self, *, force: bool) -> None:
        now_utc = self._clock().astimezone(UTC)
        now_ms = _to_ms(now_utc)
        release_ms = now_ms + self._options.coalesce_interval_ms if force else now_ms
        due = self._coalescer.due(release_ms)
        if not due:
            return
        pipe = self._valkey.pipeline(transaction=True)
        published_syms: list[str] = []
        for channel, payload in due:
            sym = channel.removeprefix("q:")
            published_syms.append(sym)
            pipe.hset(f"quote:{sym}", JSON_FIELD, payload)
            pipe.publish(channel, payload)
        try:
            pipe.execute()
        except redis.ResponseError as exc:
            _raise_if_oom(exc, self._options.bars_stream)
            raise
        for sym in published_syms:
            as_of = self._pending_trade_as_of.pop(sym, now_utc)
            self._mark_realtime(sym, as_of, now_utc)

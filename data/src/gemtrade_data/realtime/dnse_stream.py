"""DNSE LightSpeed market-data WebSocket as a `TickSource` (name "dnse").

Protocol facts (auth, limits, keepalive) are in docs/superpowers/notes/p2-dnse-stream.md.
Field mapping lives in `dnse_messages`; this module owns connections only.
"""

import asyncio
import contextlib
import datetime
import hashlib
import hmac
import json
import logging
import random
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator, Mapping, Sequence
from collections.abc import Set as AbstractSet
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, replace
from typing import Any, Literal

import msgpack
import websockets

from gemtrade_data.adapters.base import SourceAuthError, SourceSymbolError, SourceUnavailable
from gemtrade_data.adapters.dnse_source import INDEX_SYMBOLS, dnse_credentials
from gemtrade_data.config import DEFAULT_DNSE_STREAM_URL, Settings
from gemtrade_data.marketdata.backoff import backoff_delays
from gemtrade_data.marketdata.clock import MarketClock
from gemtrade_data.realtime.dnse_messages import (
    CONTROL_ACTIONS,
    SESSION_MARKETS,
    DnseFeedState,
    Instruments,
    PricedInstrument,
)
from gemtrade_data.realtime.dnse_sessions import SessionSnapshot
from gemtrade_data.realtime.dnse_trades import TradeHistory
from gemtrade_data.realtime.sources import HEARTBEAT, QUEUE_LIMIT, QueueBridge, SourceItem

logger = logging.getLogger(__name__)

SOURCE_NAME = "dnse"
BOARD = "G1"
TRADE_CHANNEL = "tick_extra"
FOREIGN_CHANNEL = "foreign"
_PairKind = Literal["channel", "trade", "foreign"]
MS_PER_SECOND = 1000
MICROS_PER_SECOND = 1_000_000
# Docs + spike: 200 (channel, symbol) pairs per connection, 10 connections per API key.
MAX_PAIRS_PER_CONNECTION = 200
MAX_CONNECTIONS = 10
# The server closes after 8 h; roll over well before so the reconnect is ours, not a drop.
MAX_CONNECTION_AGE_S = 7.5 * 3600
# DNSE recommends a client ping every 25 s. The server did not drop a silent client in the
# spike, so a dead feed is detected here: no frame at all (our pongs included) for 60 s.
PING_INTERVAL_S = 25.0
LIVENESS_TIMEOUT_S = 60.0
HANDSHAKE_TIMEOUT_S = 30.0
BACKOFF_CAP_S = 60.0
# A planned rollover still waits a little; if the server keeps expiring connections within a
# minute, the wait grows with the normal backoff instead of hammering the endpoint.
ROLLOVER_DELAY_S = 1.0
ROLLOVER_REPEAT_WINDOW_S = 60.0
SESSION_CHANNEL_PREFIX = "session."
# Always subscribed: auctions (ATO/ATC) match no trades for minutes, and only data frames
# count as liveness for failover; HOSE index snapshots arrive every ~5 s in every phase.
LIVENESS_INDEX = "VNINDEX"

Encoding = Literal["msgpack", "json"]
Connect = Callable[[str], AbstractAsyncContextManager[Any]]
Sleep = Callable[[float], Awaitable[None]]


class DnseStreamAuthError(SourceAuthError):
    """The stream refused our credentials; reconnecting will not fix it."""


class _StreamClockSkewError(ConnectionError):
    """Auth rejected due to host-vs-exchange clock skew; transient, retry with backoff."""


def _is_clock_skew_rejection(message: object) -> bool:
    if not isinstance(message, str):
        return False
    lowered = message.lower()
    return "timestamp" in lowered and "window" in lowered


class _StreamProtocolError(ConnectionError):
    """The server broke the handshake order; treated like a dropped connection."""


class _LivenessTimeoutError(TimeoutError):
    pass


@dataclass(frozen=True, slots=True)
class DnseCredentials:
    api_key: str
    api_secret: str


@dataclass(frozen=True, slots=True)
class DnseStreamOptions:
    url: str = DEFAULT_DNSE_STREAM_URL
    encoding: Encoding = "msgpack"
    max_pairs_per_connection: int = MAX_PAIRS_PER_CONNECTION
    max_connections: int = MAX_CONNECTIONS
    ping_interval_s: float = PING_INTERVAL_S
    liveness_timeout_s: float = LIVENESS_TIMEOUT_S
    handshake_timeout_s: float = HANDSHAKE_TIMEOUT_S
    max_connection_age_s: float = MAX_CONNECTION_AGE_S
    backoff_cap_s: float = BACKOFF_CAP_S
    rollover_delay_s: float = ROLLOVER_DELAY_S
    queue_limit: int = QUEUE_LIMIT
    foreign_symbols: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class BackfillResume:
    """Where the first connection backfills from after a process start: the last published
    trade per symbol (persisted seq marks), else the session open of the day."""

    from_ms: Mapping[str, int]
    session_open_ms: int | None = None

    def since_ms(self, symbol: str) -> int | None:
        return self.from_ms.get(symbol, self.session_open_ms)


@dataclass(frozen=True, slots=True)
class Shard:
    """What one connection subscribes: trade symbols plus symbol-less channels."""

    trade_symbols: tuple[str, ...]
    channels: tuple[str, ...]
    foreign_symbols: tuple[str, ...] = ()

    @property
    def pairs(self) -> int:
        return len(self.trade_symbols) + len(self.channels) + len(self.foreign_symbols)

    @property
    def reports_feed_health(self) -> bool:
        # Foreign-only sockets are independent of the active tick and session feed.
        return bool(self.channels or self.trade_symbols)

    @property
    def has_session_channels(self) -> bool:
        return any(channel.startswith(SESSION_CHANNEL_PREFIX) for channel in self.channels)

    def subscribe_message(
        self, encoding: Encoding, excluded: AbstractSet[str] = frozenset()
    ) -> dict[str, object]:
        entries: list[dict[str, object]] = []
        symbols = [symbol for symbol in self.trade_symbols if symbol not in excluded]
        if symbols:
            entries.append({"name": f"{TRADE_CHANNEL}.{BOARD}.{encoding}", "symbols": symbols})
        foreign = [symbol for symbol in self.foreign_symbols if symbol not in excluded]
        if foreign:
            entries.append({"name": f"{FOREIGN_CHANNEL}.{BOARD}.{encoding}", "symbols": foreign})
        entries.extend({"name": channel, "symbols": []} for channel in self.channels)
        return {"action": "subscribe", "channels": entries}


def auth_message(credentials: DnseCredentials, now: datetime.datetime) -> dict[str, object]:
    """Stream auth: hex HMAC-SHA256 over `key:timestamp:nonce` (not the REST signature)."""
    timestamp = int(now.timestamp())
    nonce = str(int(now.timestamp() * MICROS_PER_SECOND))
    payload = f"{credentials.api_key}:{timestamp}:{nonce}".encode()
    signature = hmac.new(credentials.api_secret.encode(), payload, hashlib.sha256).hexdigest()
    return {
        "action": "auth",
        "api_key": credentials.api_key,
        "signature": signature,
        "timestamp": timestamp,
        "nonce": nonce,
    }


def plan_shards(
    symbols: Sequence[str],
    instruments: Instruments,
    *,
    max_pairs: int,
    max_connections: int,
    encoding: Encoding = "msgpack",
    foreign_symbols: Sequence[str] = (),
) -> list[Shard]:
    """Split the subscription into connections of at most `max_pairs` (channel, symbol) pairs.

    The server accepts any symbol and then stays silent, so unknown symbols fail here.
    """
    unknown = sorted({symbol for symbol in symbols if symbol not in instruments})
    if unknown:
        raise ValueError(
            f"DNSE stream symbols not in instruments: {unknown}; the server would accept and "
            "silently ignore them. Fix --symbols or run seed-instruments / seed-derivatives"
        )
    unique = list(dict.fromkeys(symbols))
    foreign = tuple(dict.fromkeys(foreign_symbols))
    selected = set(unique)
    if any(sym not in selected or instruments[sym].kind != "stock" for sym in foreign):
        raise ValueError("foreign symbols must be stocks in the stream universe")
    index_channels = [
        f"market_index.{INDEX_SYMBOLS.get(symbol, symbol)}.{encoding}"
        for symbol in unique
        if instruments[symbol].kind == "index"
    ]
    session_channels = [f"session.{group}.{BOARD}.{encoding}" for group in SESSION_MARKETS]
    pending: list[tuple[str, _PairKind]] = [
        *((channel, "channel") for channel in session_channels + index_channels),
        *((symbol, "trade") for symbol in unique if instruments[symbol].kind != "index"),
        *((symbol, "foreign") for symbol in foreign),
    ]
    shards = [
        _shard(pending[start : start + max_pairs]) for start in range(0, len(pending), max_pairs)
    ]
    if len(shards) > max_connections:
        raise ValueError(
            f"{len(pending)} DNSE streams need {len(shards)} connections, over the "
            f"{max_connections} connections allowed per API key; subscribe fewer symbols"
        )
    return shards


def _shard(items: Sequence[tuple[str, _PairKind]]) -> Shard:
    return Shard(
        trade_symbols=tuple(name for name, kind in items if kind == "trade"),
        channels=tuple(name for name, kind in items if kind == "channel"),
        foreign_symbols=tuple(name for name, kind in items if kind == "foreign"),
    )


def _decode(raw: object) -> object:
    if isinstance(raw, bytes | bytearray):
        return msgpack.unpackb(raw)
    if isinstance(raw, str):
        return json.loads(raw)
    raise TypeError(f"unexpected frame type {type(raw).__name__}")


class DnseStreamSource:
    """Sharded DNSE stream: one connection per shard, all feeding one queue.

    Yields `DISCONNECTED` whenever a connection drops (failover reacts); a planned rollover
    (age cap or `connection_expired`) reconnects silently. After every reconnect the shard's
    trade symbols are backfilled from REST, deduplicated by `(symbol, totalVolumeTraded)`;
    with `resume`, the first connection after a process start backfills too.
    """

    name = SOURCE_NAME
    authoritative_sessions = True
    seq_dedupe = True

    def __init__(
        self,
        credentials: DnseCredentials,
        symbols: Sequence[str],
        *,
        instruments: Instruments,
        history: TradeHistory,
        clock: MarketClock,
        connect: Connect = websockets.connect,
        options: DnseStreamOptions | None = None,
        sleep: Sleep = asyncio.sleep,
        rng: random.Random | None = None,
        sessions: SessionSnapshot | None = None,
        resume: BackfillResume | None = None,
        reload_instruments: Callable[[], Instruments] | None = None,
    ) -> None:
        self._credentials = credentials
        self._resume = resume
        self._sessions = sessions
        self._dropped: set[str] = set()
        self._options = options or DnseStreamOptions()
        self._instruments: dict[str, PricedInstrument] = dict(instruments)
        self._reload_instruments = reload_instruments
        if LIVENESS_INDEX in self._instruments and LIVENESS_INDEX not in symbols:
            symbols = [*symbols, LIVENESS_INDEX]
        self._shards = plan_shards(
            symbols,
            self._instruments,
            max_pairs=self._options.max_pairs_per_connection,
            max_connections=self._options.max_connections,
            encoding=self._options.encoding,
            foreign_symbols=self._options.foreign_symbols,
        )
        self._outbound: list[asyncio.Queue[dict[str, object]]] = []
        self._history = history
        self._clock = clock
        self._connect = connect
        self._sleep = sleep
        self._rng = rng or random.Random()
        self._feed = DnseFeedState(self._instruments, src=SOURCE_NAME)
        self._started_ms = 0
        self.authenticated_connections = 0

    @property
    def skipped(self) -> dict[str, int]:
        return self._feed.skipped

    @property
    def shards(self) -> tuple[Shard, ...]:
        return tuple(self._shards)

    def subscribe(self, symbols: Sequence[str]) -> None:
        """Add trade symbols to live shards and queue subscribe frames on open sockets."""
        existing = {sym for shard in self._shards for sym in shard.trade_symbols}
        pending = [sym for sym in dict.fromkeys(symbols) if sym not in existing]
        if not pending:
            return
        if any(sym not in self._instruments for sym in pending) and self._reload_instruments:
            try:
                self._instruments.update(self._reload_instruments())
            except Exception as exc:
                logger.warning("dnse stream failed to reload instruments (%r)", exc)
        added_per_shard: dict[int, list[str]] = {}
        for symbol in pending:
            meta = self._instruments.get(symbol)
            if meta is None or meta.kind == "index":
                logger.warning(
                    "dnse stream ignores dynamic subscribe for unknown/index symbol %s", symbol
                )
                continue
            self._dropped.discard(symbol)
            target = next(
                (
                    idx
                    for idx, shard in enumerate(self._shards)
                    if shard.pairs < self._options.max_pairs_per_connection
                ),
                None,
            )
            if target is None:
                logger.warning("dnse stream shards full; cannot subscribe %s", symbol)
                continue
            shard = self._shards[target]
            self._shards[target] = replace(shard, trade_symbols=(*shard.trade_symbols, symbol))
            added_per_shard.setdefault(target, []).append(symbol)
        channel = f"{TRADE_CHANNEL}.{BOARD}.{self._options.encoding}"
        for idx, batch in added_per_shard.items():
            if idx < len(self._outbound):
                self._outbound[idx].put_nowait(
                    {"action": "subscribe", "channels": [{"name": channel, "symbols": batch}]}
                )

    def unsubscribe(self, symbols: Sequence[str]) -> None:
        """Remove trade symbols from shards and queue unsubscribe frames on open sockets."""
        removing = set(symbols)
        if not removing:
            return
        channel = f"{TRADE_CHANNEL}.{BOARD}.{self._options.encoding}"
        for idx, shard in enumerate(self._shards):
            dropped = [sym for sym in shard.trade_symbols if sym in removing]
            if not dropped:
                continue
            kept = tuple(sym for sym in shard.trade_symbols if sym not in removing)
            self._shards[idx] = replace(shard, trade_symbols=kept)
            if idx < len(self._outbound):
                self._outbound[idx].put_nowait(
                    {"action": "unsubscribe", "channels": [{"name": channel, "symbols": dropped}]}
                )

    async def stream(self) -> AsyncIterator[SourceItem]:
        self._started_ms = self._now_ms()
        queue: asyncio.Queue[SourceItem] = asyncio.Queue(maxsize=self._options.queue_limit)
        bridge = QueueBridge(queue, self.name)
        self._outbound = [asyncio.Queue() for _ in self._shards]
        tasks = [
            asyncio.create_task(self._run_shard(index, bridge))
            for index in range(len(self._shards))
        ]
        try:
            while True:
                while not queue.empty():
                    yield queue.get_nowait()
                getter = asyncio.ensure_future(queue.get())
                done, _ = await asyncio.wait({getter, *tasks}, return_when=asyncio.FIRST_COMPLETED)
                if getter in done:
                    yield getter.result()
                    continue
                getter.cancel()
                for task in tasks:
                    if task.done():
                        task.result()  # re-raises a fatal shard error (e.g. rejected auth)
                # A shard loop never ends cleanly; if one does, ending the stream lets the
                # ingestor treat it as a final disconnect instead of spinning here.
                return
        finally:
            self._outbound = []
            for task in tasks:
                task.cancel()
            for task in tasks:
                with contextlib.suppress(asyncio.CancelledError):
                    await task

    async def _run_shard(self, shard_index: int, bridge: QueueBridge) -> None:
        loop = asyncio.get_running_loop()
        outbound = self._outbound[shard_index]
        delays = self._new_delays()
        rollover_delays = self._new_delays()
        last_rollover: float | None = None
        connected_before = False
        clock_skew_logged = False
        while True:
            shard = self._shards[shard_index]
            while not outbound.empty():
                outbound.get_nowait()
            try:
                async with self._connect(self._options.url) as socket:
                    await self._open(socket, shard)
                    delays = self._new_delays()
                    clock_skew_logged = False
                    if shard.has_session_channels:
                        await self._seed_sessions(bridge)
                    if connected_before or self._resume is not None:
                        await self._backfill(shard, bridge)
                    connected_before = True
                    await self._pump(socket, bridge, outbound, shard)
            except _StreamClockSkewError as exc:
                if not clock_skew_logged:
                    logger.warning(
                        "dnse stream auth rejected on clock skew (%s); "
                        "check host NTP/system clock vs exchange time — retrying with backoff",
                        exc,
                    )
                    clock_skew_logged = True
                if shard.reports_feed_health:
                    bridge.offer_disconnect()
                await self._sleep(next(delays))
                continue
            except (OSError, TimeoutError, websockets.WebSocketException) as exc:
                logger.warning(
                    "dnse stream connection lost (%r); skipped so far %s", exc, self._feed.skipped
                )
                if shard.reports_feed_health:
                    bridge.offer_disconnect()
                await self._sleep(next(delays))
                continue
            # Planned rollover: nothing was lost (backfill covers the gap), so no DISCONNECTED.
            now = loop.time()
            repeated = last_rollover is not None and now - last_rollover < ROLLOVER_REPEAT_WINDOW_S
            last_rollover = now
            if not repeated:
                rollover_delays = self._new_delays()
            await self._sleep(next(rollover_delays) if repeated else self._options.rollover_delay_s)

    async def _open(self, socket: Any, shard: Shard) -> None:
        welcome = await self._recv_control(socket)
        if welcome.get("action") != "welcome":
            raise _StreamProtocolError(f"expected welcome, got {welcome.get('action')!r}")
        await self._send(socket, auth_message(self._credentials, self._clock.now()))
        reply = await self._recv_control(socket)
        if reply.get("action") != "auth_success":
            # Never log the whole reply: auth_success carries an account-derived user_id.
            code = reply.get("code")
            message = reply.get("message")
            detail = (
                f"DNSE stream rejected auth ({code}: {message}); "
                "check DNSE_API_KEY / DNSE_API_SECRET and that the clock is within 5 minutes"
            )
            if _is_clock_skew_rejection(message):
                raise _StreamClockSkewError(detail)
            raise DnseStreamAuthError(detail)
        self.authenticated_connections += 1
        await self._send(socket, shard.subscribe_message(self._options.encoding, self._dropped))
        logger.info(
            "dnse stream subscribed %d symbols, %d channels, %d foreign pairs",
            len(shard.trade_symbols),
            len(shard.channels),
            len(shard.foreign_symbols),
        )

    async def _recv_control(self, socket: Any) -> Mapping[str, object]:
        raw = await asyncio.wait_for(socket.recv(), timeout=self._options.handshake_timeout_s)
        try:
            message = _decode(raw)
        except (ValueError, TypeError, msgpack.UnpackException) as exc:
            raise _StreamProtocolError("undecodable handshake frame") from exc
        if not isinstance(message, Mapping):
            raise _StreamProtocolError("handshake frame is not an object")
        return message

    async def _pump(
        self,
        socket: Any,
        bridge: QueueBridge,
        outbound: asyncio.Queue[dict[str, object]],
        shard: Shard,
    ) -> None:
        """Read until the connection should roll over (returns) or dies (raises)."""
        options = self._options
        loop = asyncio.get_running_loop()
        opened = last_frame = loop.time()
        next_ping = opened + options.ping_interval_s
        recv_task: asyncio.Task[Any] = asyncio.create_task(socket.recv())
        send_task: asyncio.Task[dict[str, object]] = asyncio.create_task(outbound.get())
        try:
            while True:
                now = loop.time()
                if now - opened >= options.max_connection_age_s:
                    logger.info("dnse stream connection reached its age cap; rolling over")
                    return
                if now - last_frame >= options.liveness_timeout_s:
                    raise _LivenessTimeoutError(
                        f"no frame from DNSE for {options.liveness_timeout_s:.0f}s"
                    )
                if now >= next_ping:
                    await self._send(socket, {"action": "ping"})
                    next_ping = now + options.ping_interval_s
                wait = min(
                    next_ping,
                    last_frame + options.liveness_timeout_s,
                    opened + options.max_connection_age_s,
                )
                done, _ = await asyncio.wait(
                    {recv_task, send_task},
                    timeout=max(wait - now, 0.0),
                    return_when=asyncio.FIRST_COMPLETED,
                )
                if send_task in done:
                    await self._send(socket, send_task.result())
                    send_task = asyncio.create_task(outbound.get())
                if recv_task in done:
                    raw = recv_task.result()
                    last_frame = loop.time()
                    if not await self._handle_frame(socket, raw, bridge, shard):
                        logger.info("dnse stream connection expired by the server; rolling over")
                        return
                    recv_task = asyncio.create_task(socket.recv())
        finally:
            for task in (recv_task, send_task):
                task.cancel()
            for task in (recv_task, send_task):
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task

    async def _handle_frame(
        self, socket: Any, raw: object, bridge: QueueBridge, shard: Shard
    ) -> bool:
        """Process one frame; False when the server announced the connection's end."""
        try:
            message = _decode(raw)
        except (ValueError, TypeError, msgpack.UnpackException):
            self._feed.record_skip("undecodable")
            return True
        if not isinstance(message, Mapping) or message.get("action") not in CONTROL_ACTIONS:
            for event in self._feed.accept_message(message, received_ms=self._now_ms()):
                bridge.offer(event)
            return True
        action = message.get("action")
        if action in ("ping", "pong") and shard.reports_feed_health:
            bridge.offer(HEARTBEAT)
        if action == "ping":
            await self._send(socket, {"action": "pong", "timestamp": message.get("timestamp")})
        elif action == "error":
            logger.error("dnse stream error %s: %s", message.get("code"), message.get("message"))
        return action != "connection_expired"

    async def _backfill(self, shard: Shard, bridge: QueueBridge) -> None:
        until_ms = self._now_ms()
        for symbol in shard.trade_symbols:
            if symbol in self._dropped:
                continue
            since_ms = self._backfill_since(symbol)
            if since_ms is None or since_ms > until_ms:
                continue
            try:
                rows = await asyncio.to_thread(self._history.trades, symbol, since_ms, until_ms)
            except SourceSymbolError as exc:
                # Kept until restart; the next reconnect no longer subscribes it either.
                self._dropped.add(symbol)
                logger.warning("dnse does not know %s (%s); dropping it from the feed", symbol, exc)
                continue
            except (SourceUnavailable, SourceAuthError) as exc:
                logger.warning("dnse backfill for %s failed (%s); gap stays open", symbol, exc)
                continue
            for tick in self._feed.accept_trade_rows(rows):
                bridge.offer(tick)

    def _backfill_since(self, symbol: str) -> int | None:
        seen = self._feed.last_trade_ms(symbol)
        if seen is not None:
            return seen
        if self._resume is not None:
            return self._resume.since_ms(symbol)
        return self._started_ms

    async def _seed_sessions(self, bridge: QueueBridge) -> None:
        """DNSE pushes phase changes only; after a (re)connect the current phase comes from
        REST so a restart or a missed transition does not leave a stale phase."""
        if self._sessions is None:
            return
        for event in await asyncio.to_thread(self._sessions.current_sessions):
            bridge.offer(event)

    async def _send(self, socket: Any, message: Mapping[str, object]) -> None:
        if self._options.encoding == "msgpack":
            await socket.send(msgpack.packb(message))
        else:
            await socket.send(json.dumps(message))

    def _new_delays(self) -> Iterator[float]:
        return backoff_delays(cap=self._options.backoff_cap_s, rng=self._rng)

    def _now_ms(self) -> int:
        return int(self._clock.now().timestamp() * MS_PER_SECOND)


def build_dnse_stream_source(
    settings: Settings,
    symbols: Sequence[str],
    *,
    instruments: Instruments,
    history: TradeHistory,
    clock: MarketClock,
    sessions: SessionSnapshot | None = None,
    resume: BackfillResume | None = None,
    reload_instruments: Callable[[], Instruments] | None = None,
    foreign_symbols: tuple[str, ...] = (),
) -> DnseStreamSource:
    api_key, api_secret = dnse_credentials(settings)
    return DnseStreamSource(
        DnseCredentials(api_key, api_secret),
        symbols,
        instruments=instruments,
        history=history,
        clock=clock,
        options=DnseStreamOptions(url=settings.dnse_stream_url, foreign_symbols=foreign_symbols),
        sessions=sessions,
        resume=resume,
        reload_instruments=reload_instruments,
    )

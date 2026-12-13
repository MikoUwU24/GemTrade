import datetime
import json
import logging
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable

import psycopg
import pydantic
import redis

from gemtrade_data.alerts.engine import AlertEngine
from gemtrade_data.alerts.model import BarInput
from gemtrade_data.alerts.store import Firing
from gemtrade_data.contracts import ALERTS_CHANGED_CHANNEL
from gemtrade_data.contracts._generated import (
    AlertChangeEvent,
    BarEvent,
    ClockEvent,
    Quote,
    Session,
    SessionEvent,
    Tick,
)
from gemtrade_data.international.symbols import is_us_symbol
from gemtrade_data.marketdata.bus import (
    PHASE_FIELD_PREFIX,
    SYS_CHANNEL,
    SYS_STATE_KEY,
    TICK_STREAM,
)
from gemtrade_data.marketdata.clock import VIETNAM_TZ, MarketClock
from gemtrade_data.realtime.bar_builder import DEFAULT_LATE_MS, Bar1m, BarBuilder, BarUpdate
from gemtrade_data.realtime.bars_repo import Bar1mRow, upsert_bars_1m, upsert_latest_prices
from gemtrade_data.realtime.coalescer import Coalescer
from gemtrade_data.realtime.quote_book import PriceLimits, QuoteBook
from gemtrade_data.realtime.reference_prices import (
    InstrumentMeta,
    load_instruments,
    load_price_limits,
)
from gemtrade_data.realtime.session_hours import DERIVATIVES_MARKET
from gemtrade_data.realtime.stream_entries import (
    ensure_group,
    parse_tick,
    read_group,
    stream_id_key,
)

logger = logging.getLogger(__name__)

GROUP = "processor"
BARS_STREAM = "md:bars:1m"
BARS_STREAM_MAXLEN = 1_000_000
# Processor-private keys: closed bars not yet in ohlcv_1m, and the last phase per market.
PENDING_BARS_KEY = "proc:ohlcv_1m:pending"
# Alert firings whose Postgres commit failed; acked ticks must not lose them.
PENDING_FIRINGS_KEY = "proc:alerts:pending"
SESSIONS_KEY = "proc:sessions"
JSON_FIELD = "json"
LAST_ID_FIELD = "last_id"
CRYPTO_PREFIX = "BINANCE:"
CRYPTO_PRICE_SCALE = 8
# HOSE hours drive every VN market (session_hours.py), so its phase is the fallback.
DEFAULT_VN_MARKET = "HOSE"
LISTED = "listed"
MS_PER_SECOND = 1000
REPLAY_REWIND_MS = 60_000
TIME_SALES_MAX_ROWS = 500
TRADES_TTL_S = 345_600
# One command inside the tick MULTI, even for a 500-symbol batch. Each key's length
# precedes its entries in ARGV. LPUSH reverses arrival order, newest trade first.
_WRITE_TRADES = """
local offset = 3
for _, key in ipairs(KEYS) do
    local last = offset + tonumber(ARGV[offset])
    redis.call('LPUSH', key, unpack(ARGV, offset + 1, last))
    redis.call('LTRIM', key, 0, ARGV[1])
    redis.call('EXPIRE', key, ARGV[2])
    offset = last + 1
end
return #KEYS
"""
_READ_PENDING = "0"
_READ_NEW = ">"


@runtime_checkable
class EventTimeClock(MarketClock, Protocol):
    """A clock driven by the feed itself (replay): the processor advances it per tick."""

    def advance_to(self, ts_ms: int) -> None: ...

    def reset_to(self, ts_ms: int) -> None: ...


def _session_market(meta: InstrumentMeta | None) -> str:
    if meta is None:
        return DEFAULT_VN_MARKET
    # Futures are listed under HNX but follow their own hours (SessionEvent from FIO).
    return DERIVATIVES_MARKET if meta.kind == "future" else meta.exchange


class ProcessorStore(Protocol):
    def load_instruments(self) -> Mapping[str, InstrumentMeta]: ...

    def load_price_limits(
        self, trading_date: datetime.date, instruments: Mapping[str, InstrumentMeta]
    ) -> Mapping[str, PriceLimits]: ...

    def upsert_bars(self, rows: Sequence[Bar1mRow]) -> None: ...


class PgProcessorStore:
    """Postgres side of the processor; reconnects lazily after a broken connection."""

    def __init__(self, connect: Callable[[], psycopg.Connection]) -> None:
        self._connect = connect
        self._conn: psycopg.Connection | None = None

    def load_instruments(self) -> Mapping[str, InstrumentMeta]:
        return self._read(load_instruments)

    def load_price_limits(
        self, trading_date: datetime.date, instruments: Mapping[str, InstrumentMeta]
    ) -> Mapping[str, PriceLimits]:
        return self._read(lambda conn: load_price_limits(conn, instruments, trading_date))

    def upsert_bars(self, rows: Sequence[Bar1mRow]) -> None:
        conn = self._connection()
        try:
            upsert_bars_1m(conn, rows)
            upsert_latest_prices(conn, rows)
            conn.commit()
        except Exception:
            self._discard_transaction(conn)
            raise

    def _read[T](self, query: Callable[[psycopg.Connection], T]) -> T:
        conn = self._connection()
        try:
            return query(conn)
        finally:
            self._discard_transaction(conn)

    def _connection(self) -> psycopg.Connection:
        if self._conn is None or self._conn.closed or self._conn.broken:
            self._conn = self._connect()
        return self._conn

    @staticmethod
    def _discard_transaction(conn: psycopg.Connection) -> None:
        if not conn.closed and not conn.broken:
            conn.rollback()


@dataclass(frozen=True)
class ProcessorDeps:
    valkey: redis.Redis
    store: ProcessorStore
    clock: MarketClock
    # Paces ohlcv_1m flushes; not market time, so it is not the MarketClock.
    monotonic: Callable[[], float] = time.monotonic
    alerts: AlertEngine | None = None


# Per channel (q:, idx:, forming bar:). The gateway adds its own 1 Hz batching per socket; two
# stacked 1 s limits measured p95 1.84 s against the 1.5 s SLO (architecture §5.7.5, AT-S4-10).
PUBLISH_INTERVAL_MS = 250


@dataclass(frozen=True)
class ProcessorOptions:
    consumer: str = "processor-1"
    batch_size: int = 500
    block_ms: int | None = 200
    publish_interval_ms: int = PUBLISH_INTERVAL_MS
    flush_interval_s: float = 1.0
    late_ms: int = DEFAULT_LATE_MS
    # seed-reference may finish after the day was seeded (it runs 06:00-08:05 VN), so the
    # limits are re-read during the day.
    reference_reload_s: float = 300.0
    # Heals a missed alerts:changed message (the API does not retry its publish).
    alerts_resync_s: float = 60.0
    # Back-off after a failed alert commit or load, so a down Postgres is not hit per batch.
    alerts_retry_s: float = 5.0


@dataclass
class _Batch:
    ack_ids: list[str] = field(default_factory=list)
    quotes: dict[str, tuple[Quote, str]] = field(default_factory=dict)
    bar_updates: list[BarUpdate] = field(default_factory=list)
    firings: list[Firing] = field(default_factory=list)
    trades: dict[str, list[str]] = field(default_factory=dict)
    trade_resets: set[str] = field(default_factory=set)

    def record_trade(self, tick: Tick) -> None:
        if tick.vol <= 0:
            return
        key = _trades_key(tick.sym, tick.ts)
        entry = json.dumps([tick.ts, tick.px, tick.vol, tick.side], separators=(",", ":"))
        self.trades.setdefault(key, []).append(entry)

    def write_trades(self, pipe: Any) -> None:
        if self.trade_resets:
            pipe.delete(*self.trade_resets)
        if not self.trades:
            return
        args: list[int | str] = [TIME_SALES_MAX_ROWS - 1, TRADES_TTL_S]
        for entries in self.trades.values():
            # A custom processor batch size can exceed the list cap (and Lua's unpack limit).
            recent = entries[-TIME_SALES_MAX_ROWS:]
            args.append(len(recent))
            args.extend(recent)
        pipe.eval(_WRITE_TRADES, len(self.trades), *self.trades, *args)


def bar_event(sym: str, bar: Bar1m, *, closed: bool) -> BarEvent:
    return BarEvent.model_validate(
        {"v": 1, "sym": sym, "b": list(bar.as_tuple()), "closed": closed}
    )


def quote_channel(meta: InstrumentMeta) -> str:
    prefix = "idx" if meta.kind == "index" else "q"
    return f"{prefix}:{meta.symbol}"


def bar_channel(sym: str) -> str:
    return f"bar:{sym}:1m"


def _to_ms(moment: datetime.datetime) -> int:
    return int(moment.timestamp() * MS_PER_SECOND)


def _vn_date(ts_ms: int) -> datetime.date:
    return datetime.datetime.fromtimestamp(ts_ms / MS_PER_SECOND, tz=VIETNAM_TZ).date()


def _trades_key(sym: str, ts_ms: int) -> str:
    return f"trades:{sym}:{_vn_date(ts_ms)}"


def _bar_row(sym: str, bar: Bar1m) -> Bar1mRow:
    start = datetime.datetime.fromtimestamp(bar.start_ms / MS_PER_SECOND, tz=datetime.UTC)
    return Bar1mRow(sym, start, bar.open, bar.high, bar.low, bar.close, bar.volume)


def _bar_from_event(event: BarEvent) -> Bar1m:
    start_ms, open_, high, low, close, volume = (item.root for item in event.b)
    return Bar1m(start_ms, open_, high, low, close, volume)


class Processor:
    """Reads `md:ticks` (group `processor`) and maintains quotes and 1m bars in Valkey.

    Each step writes hashes, bar events, due publishes and the XACK of its entries in one
    MULTI, so a crash never acks a tick whose state was not written. `quote:{sym}` also
    stores the last stream id applied to that symbol (`last_id`); after a restart, entries
    at or below it are acked without being counted again.
    """

    def __init__(self, deps: ProcessorDeps, options: ProcessorOptions | None = None) -> None:
        self._deps = deps
        self._options = options or ProcessorOptions()
        self._valkey = deps.valkey
        self._clock = deps.clock
        self._replay_clock = deps.clock if isinstance(deps.clock, EventTimeClock) else None
        self._alerts = deps.alerts
        self._bars = BarBuilder(late_ms=self._options.late_ms)
        self._quotes = QuoteBook(session_of=self._session_of)
        self._coalescer = Coalescer(min_interval_ms=self._options.publish_interval_ms)
        self._instruments: Mapping[str, InstrumentMeta] = {}
        self._sessions: dict[str, Session] = {}
        self._last_ids: dict[str, tuple[int, int]] = {}
        self._latest_bar_start: dict[str, int] = {}
        self._restored_quotes: list[Quote] = []
        self._pending_rows: dict[str, Bar1mRow] = {}
        self._unknown_logged: set[str] = set()
        self._trading_date: datetime.date | None = None
        self._cursor = _READ_PENDING
        self._last_flush = float("-inf")
        self._last_limits_load = float("-inf")
        self._last_alerts_sync = float("-inf")
        self._firings_retry_at = float("-inf")
        self._pending_firings: dict[str, Firing] = {}
        self._pubsub = self._valkey.pubsub()

    def start(self) -> None:
        ensure_group(self._valkey, GROUP)
        if self._alerts is not None:
            self._pubsub.subscribe(SYS_CHANNEL, ALERTS_CHANGED_CHANNEL)
            self._sync_alerts(self._alerts.load)
        else:
            self._pubsub.subscribe(SYS_CHANNEL)
        self._instruments = self._deps.store.load_instruments()
        self._restore_sessions()
        self._restore_quotes()
        self._restore_bars()
        self._restore_pending_rows()
        self._restore_pending_firings()

    def close(self) -> None:
        self._pubsub.close()

    def step(self) -> int:
        """One read-process-write round; returns the number of stream entries handled."""
        self._drain_system_messages()
        entries = self._read_entries()
        batch = _Batch()
        for entry_id, fields in entries:
            self._handle_entry(entry_id, fields, batch)
        self._roll_day_by_clock()
        due_updates = self._bars.close_due(self._now_ms())
        batch.bar_updates.extend(due_updates)
        if self._alerts is not None and due_updates:
            self._evaluate_closed_bars(due_updates, batch)
        self._write(batch)
        self._flush_bars()
        self._reload_limits()
        self._resync_alerts()
        return len(entries)

    def _read_entries(self) -> list[tuple[str, dict[str, str] | None]]:
        if self._cursor == _READ_PENDING:
            entries = self._xreadgroup(block_ms=None)
            if entries:
                return entries
            self._cursor = _READ_NEW
        return self._xreadgroup(block_ms=self._options.block_ms)

    def _xreadgroup(self, block_ms: int | None) -> list[tuple[str, dict[str, str] | None]]:
        return read_group(
            self._valkey,
            GROUP,
            self._options.consumer,
            self._cursor,
            self._options.batch_size,
            block_ms,
        )

    def _handle_entry(self, entry_id: str, fields: Mapping[str, str] | None, batch: _Batch) -> None:
        batch.ack_ids.append(entry_id)
        if not fields:
            logger.warning("md:ticks entry %s was trimmed before processing; skipped", entry_id)
            return
        try:
            tick = parse_tick(fields)
        except (ValueError, pydantic.ValidationError):
            logger.exception("malformed md:ticks entry %s skipped: %s", entry_id, dict(fields))
            return
        if self._replay_clock is not None:
            if self._now_ms() - tick.ts > REPLAY_REWIND_MS:
                self._replay_clock.reset_to(tick.ts)
            else:
                self._replay_clock.advance_to(tick.ts)
        self._ensure_trading_date()
        meta = self._meta(tick.sym)
        if meta is None:
            self._log_unknown(tick.sym)
            return
        key = stream_id_key(entry_id)
        if key <= self._last_ids.get(tick.sym, (-1, -1)):
            return
        # Only a looped/restarted replay rewinds; a late live tick must not wipe the day's state.
        if self._replay_clock is not None:
            self._reset_if_rewound(tick.sym, tick.ts, batch)
        batch.quotes[tick.sym] = (self._quotes.apply(tick), entry_id)
        if meta.kind != "index":  # Index ticks carry a volume delta but are not trades (BR-127).
            batch.record_trade(tick)
        updates = self._bars.add(tick)
        batch.bar_updates.extend(updates)
        if self._alerts is not None:
            tick_firings = self._alerts.on_tick(tick.sym, tick.px, tick.ts)
            if tick_firings:
                batch.firings.extend(tick_firings)
            if len(updates) > 1 or (updates and updates[0].closed):
                self._evaluate_closed_bars(updates, batch)
        self._last_ids[tick.sym] = key

    def _reset_if_rewound(self, sym: str, tick_ts: int, batch: _Batch) -> None:
        latest_ts = max(self._quotes.latest_ts(sym) or -1, self._latest_bar_start.get(sym, -1))
        if latest_ts - tick_ts > REPLAY_REWIND_MS:
            key = _trades_key(sym, tick_ts)
            batch.trades.pop(key, None)
            batch.trade_resets.add(key)
            self._quotes.reset(sym)
            self._bars.reset(sym)
            self._latest_bar_start.pop(sym, None)
            if self._alerts is not None:
                self._alerts.reset_symbol(sym)

    def _meta(self, sym: str) -> InstrumentMeta | None:
        if sym in self._instruments:
            return self._instruments[sym]
        if sym.startswith(CRYPTO_PREFIX):
            # Crypto feeds (dev demo) have no instruments row; ohlcv_1m skips them (FK).
            return InstrumentMeta(sym, "crypto", "BINANCE", CRYPTO_PRICE_SCALE)
        return None

    def _log_unknown(self, sym: str) -> None:
        if sym in self._unknown_logged:
            return
        self._unknown_logged.add(sym)
        logger.warning("tick for %s ignored: symbol not in instruments", sym)

    def _roll_day_by_clock(self) -> None:
        """Seed a new trading date as soon as the clock reaches it, not on its first tick: the
        board must show today's reference before the open. A replay clock has no time until
        the first tick, so it only rolls once a date was set from the feed."""
        if self._replay_clock is not None and self._trading_date is None:
            return
        self._ensure_trading_date()

    def _ensure_trading_date(self) -> None:
        today = self._clock.trading_date()
        if today == self._trading_date:
            return
        # New listings appear overnight, so the catalog is refreshed with the references.
        self._instruments = self._deps.store.load_instruments()
        self._unknown_logged.clear()
        limits = self._deps.store.load_price_limits(today, self._instruments)
        self._last_limits_load = self._deps.monotonic()
        self._quotes.start_day(limits)
        # open == 0 marks a seeded quote (no trade yet), which carries no state to resume.
        resumed = [
            quote
            for quote in self._restored_quotes
            if _vn_date(quote.ts) == today and quote.open > 0
        ]
        for quote in resumed:
            self._quotes.restore(quote)
        self._restored_quotes = []
        self._trading_date = today
        self._write_opening_quotes(skip={quote.sym for quote in resumed})
        self._clear_stale_quotes(today)
        priced = sum(1 for value in limits.values() if value.ref)
        logger.info("trading date %s: %d reference prices loaded", today, priced)

    def _clear_stale_quotes(self, today: datetime.date) -> None:
        """Delete quote:* keys for non-listed symbols whose quote is from a prior VN trading date.

        Listed instruments are already overwritten by _write_opening_quotes (or resumed today).
        Non-listed keys (expired contracts, replay leftovers, prior-day crypto) would otherwise
        linger in Valkey across trading dates.
        """
        listed = {sym for sym, meta in self._instruments.items() if meta.status == LISTED}
        stale_keys: list[str] = []
        stale_syms: list[str] = []
        for raw_key in self._valkey.scan_iter(match="quote:*"):
            key = _text(raw_key)
            sym = key.removeprefix("quote:")
            if sym in listed or is_us_symbol(sym):
                continue
            stored = self._read_hash(key)
            raw_json = stored.get(JSON_FIELD)
            if raw_json is not None:
                try:
                    quote = Quote.model_validate_json(raw_json)
                    if _vn_date(quote.ts) >= today:
                        continue
                except (ValueError, pydantic.ValidationError):
                    pass
            stale_keys.append(key)
            stale_syms.append(sym)
        if not stale_keys:
            return
        pipe = self._valkey.pipeline(transaction=False)
        for key in stale_keys:
            pipe.delete(key)
        pipe.execute()
        for sym in stale_syms:
            self._last_ids.pop(sym, None)
        logger.info(
            "trading date %s: cleared %d stale quote keys (%s)",
            today,
            len(stale_keys),
            ", ".join(stale_syms[:5]),
        )

    def _reload_limits(self) -> None:
        now = self._deps.monotonic()
        if self._trading_date is None:
            return
        if now - self._last_limits_load < self._options.reference_reload_s:
            return
        self._last_limits_load = now
        try:
            limits = self._deps.store.load_price_limits(self._trading_date, self._instruments)
        except Exception:
            # Quotes keep the limits they have; the next interval tries again.
            logger.exception(
                "reloading reference prices failed; retrying in %.0f s",
                self._options.reference_reload_s,
            )
            return
        changed = self._quotes.update_limits(limits)
        if not changed:
            return
        # Snapshot-only, like the opening seeds: the next trade publishes the new limits.
        now_ms = self._now_ms()
        pipe = self._valkey.pipeline(transaction=False)
        for sym in changed:
            meta = self._instruments.get(sym)
            if meta is not None and meta.status == LISTED:
                quote = self._quotes.current_quote(sym, ts=now_ms)
                pipe.hset(f"quote:{sym}", JSON_FIELD, quote.model_dump_json())
        pipe.execute()
        logger.info("reference prices changed for %d symbols", len(changed))

    def _write_opening_quotes(self, skip: set[str]) -> None:
        """Snapshot-only seeds (no publish): yesterday's quote must not linger until the
        first trade, and untraded symbols still show px = ref with today's band.
        Only `json` is written, so the restart-dedupe `last_id` survives."""
        now_ms = self._now_ms()
        pipe = self._valkey.pipeline(transaction=False)
        for sym, meta in self._instruments.items():
            if meta.status != LISTED or sym in skip:
                continue
            seed = self._quotes.opening_quote(sym, ts=now_ms)
            pipe.hset(f"quote:{sym}", JSON_FIELD, seed.model_dump_json())
        pipe.execute()

    def _session_of(self, sym: str) -> Session:
        if sym.startswith(CRYPTO_PREFIX):
            return Session.CONT
        market = _session_market(self._instruments.get(sym))
        return self._sessions.get(market) or self._sessions.get(DEFAULT_VN_MARKET, Session.CLOSED)

    def _drain_system_messages(self) -> None:
        while (message := self._pubsub.get_message(timeout=0.0)) is not None:
            if message.get("type") == "message":
                channel = _text(message["channel"])
                data = _text(message["data"])
                if channel == ALERTS_CHANGED_CHANNEL:
                    self._handle_alert_change(data)
                else:
                    self._handle_system_message(data)

    def _resync_alerts(self) -> None:
        if self._alerts is None:
            return
        interval = (
            self._options.alerts_resync_s
            if self._alerts.is_loaded
            else self._options.alerts_retry_s
        )
        if self._deps.monotonic() - self._last_alerts_sync < interval:
            return
        self._sync_alerts(self._alerts.resync)

    def _sync_alerts(self, sync: Callable[[], None]) -> None:
        # Quotes and bars must keep flowing while Postgres is down; alerts catch up later.
        self._last_alerts_sync = self._deps.monotonic()
        try:
            sync()
        except psycopg.Error:
            logger.exception("loading active alerts failed; quotes continue, will retry")

    def _handle_alert_change(self, raw: str) -> None:
        if self._alerts is None:
            return
        try:
            event = AlertChangeEvent.model_validate_json(raw)
        except pydantic.ValidationError:
            logger.exception("malformed %s message ignored: %s", ALERTS_CHANGED_CHANNEL, raw)
            return
        alert_id, op = str(event.id), event.op.value
        try:
            self._alerts.apply_change(alert_id, op)
        except Exception:
            logger.exception("failed to apply %s for %s (%s)", ALERTS_CHANGED_CHANNEL, alert_id, op)

    def _evaluate_closed_bars(self, updates: Sequence[BarUpdate], batch: _Batch) -> None:
        assert self._alerts is not None
        for update in updates:
            if not update.closed:
                continue
            bar = BarInput(
                start_ms=update.bar.start_ms,
                open=update.bar.open,
                high=update.bar.high,
                low=update.bar.low,
                close=update.bar.close,
                volume=update.bar.volume,
                reference=self._quotes.reference_of(update.sym),
            )
            firings = self._alerts.on_bar_closed(update.sym, bar)
            if firings:
                batch.firings.extend(firings)

    def _handle_system_message(self, raw: str) -> None:
        try:
            payload = json.loads(raw)
            kind = payload.get("kind")
            if kind == "session":
                self._apply_session(SessionEvent.model_validate(payload))
            elif kind == "clock" and self._replay_clock is not None:
                self._replay_clock.advance_to(ClockEvent.model_validate(payload).ts)
        except (ValueError, AttributeError, pydantic.ValidationError):
            logger.exception("malformed sys:session message ignored: %s", raw)

    def _apply_session(self, event: SessionEvent) -> None:
        phase = Session(event.phase.value)
        before = {sym: self._session_of(sym) for sym in self._instruments}
        self._sessions[event.market] = phase
        self._valkey.hset(SESSIONS_KEY, event.market, phase.value)
        self._rewrite_quote_sessions([sym for sym, old in before.items() if old is not phase])
        if phase is not Session.CLOSED:
            return
        closing = [sym for sym in self._instruments if self._session_of(sym) is Session.CLOSED]
        updates = self._bars.close_symbols(closing)
        if updates:
            close_batch = _Batch(bar_updates=updates)
            if self._alerts is not None:
                self._evaluate_closed_bars(updates, close_batch)
            self._write(close_batch)

    def _rewrite_quote_sessions(self, symbols: Sequence[str]) -> None:
        """Snapshot-only: the gateway gets the phase from sys:session itself, so a burst of
        quote publishes for a phase change would carry no new information."""
        if not symbols:
            return
        reads = self._valkey.pipeline(transaction=False)
        for sym in symbols:
            reads.hget(f"quote:{sym}", JSON_FIELD)
        writes = self._valkey.pipeline(transaction=True)
        for sym, raw in zip(symbols, reads.execute(), strict=True):
            if raw is None:
                continue
            quote = Quote.model_validate_json(raw)
            updated = quote.model_copy(update={"session": self._session_of(sym)})
            writes.hset(f"quote:{sym}", JSON_FIELD, updated.model_dump_json())
        writes.execute()

    def _commit_firings(
        self, new_firings: Sequence[Firing]
    ) -> tuple[list[tuple[str, str]], dict[str, Firing], list[str]]:
        """Commit queued then new firings; returns (notifications, to persist, to clear).

        A Postgres error keeps the rest queued (and persisted in Valkey with this batch's
        XACK), so the ticks are acked without losing a firing; alert_events dedupes retries.
        """
        queue = dict(self._pending_firings)
        fresh: dict[str, Firing] = {}
        for firing in new_firings:
            key = _firing_key(firing)
            if key not in queue:
                queue[key] = fresh[key] = firing
        notifications: list[tuple[str, str]] = []
        done: list[str] = []
        can_commit = self._alerts is not None and self._alerts.is_loaded
        if queue and can_commit and self._deps.monotonic() >= self._firings_retry_at:
            assert self._alerts is not None
            for key, firing in queue.items():
                try:
                    notif_id = self._alerts.commit_firing(firing)
                except psycopg.Error:
                    logger.exception(
                        "committing alert firing %s failed; %d queued for retry",
                        key,
                        len(queue) - len(done),
                    )
                    self._firings_retry_at = self._deps.monotonic() + self._options.alerts_retry_s
                    break
                done.append(key)
                if notif_id is not None:
                    notifications.append((firing.user_id, notif_id))
        finished = set(done)
        to_clear = [key for key in done if key in self._pending_firings]
        self._pending_firings = {k: f for k, f in queue.items() if k not in finished}
        to_persist = {k: f for k, f in fresh.items() if k not in finished}
        return notifications, to_persist, to_clear

    def _write(self, batch: _Batch) -> None:
        notifications, to_persist, to_clear = self._commit_firings(batch.firings)

        now_ms = self._now_ms()
        pipe = self._valkey.pipeline(transaction=True)
        for key, firing in to_persist.items():
            pipe.hset(PENDING_FIRINGS_KEY, key, _firing_to_json(firing))
        if to_clear:
            pipe.hdel(PENDING_FIRINGS_KEY, *to_clear)
        for sym, (quote, last_id) in batch.quotes.items():
            payload = quote.model_dump_json()
            pipe.hset(f"quote:{sym}", mapping={JSON_FIELD: payload, LAST_ID_FIELD: last_id})
            meta = self._meta(sym)
            if meta is not None:
                self._coalescer.offer(quote_channel(meta), payload, now_ms)
        for update in batch.bar_updates:
            self._write_bar(pipe, update, now_ms)
        for channel, payload in self._coalescer.due(now_ms):
            pipe.publish(channel, payload)
        batch.write_trades(pipe)
        if batch.ack_ids:
            pipe.xack(TICK_STREAM, GROUP, *batch.ack_ids)
        pipe.execute()

        if notifications:
            notify_pipe = self._valkey.pipeline(transaction=False)
            for user_id, notif_id in notifications:
                notify_pipe.publish(
                    f"user:{user_id}",
                    json.dumps({"evt": "notification", "id": notif_id, "type": "alert_fired"}),
                )
            notify_pipe.execute()

    def _write_bar(self, pipe: Any, update: BarUpdate, now_ms: int) -> None:
        payload = bar_event(update.sym, update.bar, closed=update.closed).model_dump_json()
        channel = bar_channel(update.sym)
        # A revision of an older bar must not replace the newer bar in the snapshot hash.
        is_latest = update.bar.start_ms >= self._latest_bar_start.get(update.sym, -1)
        if is_latest:
            self._latest_bar_start[update.sym] = update.bar.start_ms
            pipe.hset(f"bar1m:{update.sym}", JSON_FIELD, payload)
        if not update.closed:
            self._coalescer.offer(channel, payload, now_ms)
            return
        if is_latest:
            self._coalescer.discard(channel)
        pipe.publish(channel, payload)
        pipe.xadd(
            BARS_STREAM,
            {
                "v": "1",
                "sym": update.sym,
                "b": json.dumps(list(update.bar.as_tuple())),
                "closed": "true",
            },
            maxlen=BARS_STREAM_MAXLEN,
            approximate=True,
        )
        if update.sym in self._instruments:
            row_key = f"{update.sym}|{update.bar.start_ms}"
            self._pending_rows[row_key] = _bar_row(update.sym, update.bar)
            pipe.hset(PENDING_BARS_KEY, row_key, json.dumps(list(update.bar.as_tuple())))

    def _flush_bars(self) -> None:
        now = self._deps.monotonic()
        if not self._pending_rows or now - self._last_flush < self._options.flush_interval_s:
            return
        self._last_flush = now
        flushed = dict(self._pending_rows)
        try:
            self._deps.store.upsert_bars(list(flushed.values()))
        except Exception:
            # Bars stay buffered (memory + PENDING_BARS_KEY) and are retried next flush.
            logger.exception("ohlcv_1m upsert of %d bars failed; will retry", len(flushed))
            return
        for row_key in flushed:
            del self._pending_rows[row_key]
        self._valkey.hdel(PENDING_BARS_KEY, *flushed.keys())

    def _restore_sessions(self) -> None:
        """Our own last phases, overridden by the ingestor's `sys:state`: it may have
        published a change while this process was down."""
        stored = self._read_hash(SESSIONS_KEY)
        self._sessions = {market: Session(phase) for market, phase in stored.items()}
        for name, raw in self._read_hash(SYS_STATE_KEY).items():
            if not name.startswith(PHASE_FIELD_PREFIX):
                continue
            try:
                phase = Session(json.loads(raw)["phase"])
            except (ValueError, KeyError, TypeError):
                logger.warning("unreadable %s field %s ignored: %s", SYS_STATE_KEY, name, raw)
                continue
            self._sessions[name.removeprefix(PHASE_FIELD_PREFIX)] = phase

    def _restore_quotes(self) -> None:
        for key in self._valkey.scan_iter(match="quote:*"):
            if is_us_symbol(_text(key).removeprefix("quote:")):
                continue
            stored = self._read_hash(key)
            if JSON_FIELD not in stored:
                continue
            try:
                quote = Quote.model_validate_json(stored[JSON_FIELD])
                raw_last_id = stored.get(LAST_ID_FIELD)
                last_id = stream_id_key(raw_last_id) if raw_last_id else None
            except (ValueError, pydantic.ValidationError):
                logger.warning("corrupt %s entry ignored: %s", _text(key), stored[JSON_FIELD])
                continue
            self._restored_quotes.append(quote)
            if last_id is not None:
                self._last_ids[quote.sym] = last_id

    def _restore_bars(self) -> None:
        for key in self._valkey.scan_iter(match="bar1m:*"):
            if is_us_symbol(_text(key).removeprefix("bar1m:")):
                continue
            raw = self._read_hash(key).get(JSON_FIELD)
            if raw is None:
                continue
            try:
                event = BarEvent.model_validate_json(raw)
            except (ValueError, pydantic.ValidationError):
                logger.warning("corrupt %s entry ignored: %s", _text(key), raw)
                continue
            bar = _bar_from_event(event)
            self._bars.restore(event.sym, bar, closed=event.closed)
            self._latest_bar_start[event.sym] = bar.start_ms

    def _restore_pending_rows(self) -> None:
        for row_key, raw in self._read_hash(PENDING_BARS_KEY).items():
            sym = row_key.rpartition("|")[0]
            start_ms, open_, high, low, close, volume = json.loads(raw)
            bar = Bar1m(start_ms, open_, high, low, close, volume)
            self._pending_rows[row_key] = _bar_row(sym, bar)

    def _restore_pending_firings(self) -> None:
        for key, raw in self._read_hash(PENDING_FIRINGS_KEY).items():
            self._pending_firings[key] = _firing_from_json(raw)

    def _read_hash(self, key: str | bytes) -> dict[str, str]:
        stored = self._valkey.hgetall(key)
        return {_text(name): _text(value) for name, value in stored.items()}

    def _now_ms(self) -> int:
        return _to_ms(self._clock.now())


def _firing_key(firing: Firing) -> str:
    return f"{firing.alert_id}|{firing.bar_ts_ms}"


def _firing_to_json(firing: Firing) -> str:
    return json.dumps(
        {
            "alert_id": firing.alert_id,
            "user_id": firing.user_id,
            "symbol": firing.symbol,
            "bar_ts_ms": firing.bar_ts_ms,
            "payload": firing.payload,
            "fires_once": firing.fires_once,
        }
    )


def _firing_from_json(raw: str) -> Firing:
    data = json.loads(raw)
    return Firing(
        alert_id=str(data["alert_id"]),
        user_id=str(data["user_id"]),
        symbol=str(data["symbol"]),
        bar_ts_ms=int(data["bar_ts_ms"]),
        payload=dict(data["payload"]),
        fires_once=bool(data["fires_once"]),
    )


def _text(value: str | bytes) -> str:
    return value.decode() if isinstance(value, bytes) else value


def run_processor(
    deps: ProcessorDeps,
    options: ProcessorOptions | None = None,
    should_stop: Callable[[], bool] = lambda: False,
) -> None:
    """Run until `should_stop()`; Valkey errors propagate so the supervisor restarts us and
    the next start resumes from the pending entries."""
    processor = Processor(deps, options)
    processor.start()
    try:
        while not should_stop():
            processor.step()
    finally:
        processor.close()

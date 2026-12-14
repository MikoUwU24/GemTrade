"""Orchestration loop for `ingest-us` (delayed 15m poll, FX poll, IEX stream, degraded mode)."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol

import psycopg
import redis

from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, SourceSwitchEvent
from gemtrade_data.international.alpaca_client import wait_or_stop
from gemtrade_data.international.delayed_poller import (
    PollOutcome,
    delayed_poll_session,
    floor_15,
)
from gemtrade_data.international.freshness import (
    Freshness,
    MarketStatus,
    SessionLookup,
    SessionWindow,
    market_status_key,
)
from gemtrade_data.international.seed import US_REALTIME_GROUP, US_UNIVERSE_GROUP
from gemtrade_data.international.symbols import US_MARKET
from gemtrade_data.marketdata.backoff import backoff_delays

logger = logging.getLogger(__name__)

DELAYED_POLL_MINUTES = frozenset({1, 16, 31, 46})
DELAYED_SLOT_OFFSET = timedelta(minutes=1)
DELAYED_SLOT_INTERVAL = timedelta(minutes=15)
TICK_ERROR_BACKOFF_BASE_S = 1.0
TICK_ERROR_BACKOFF_MAX_EXPONENT = 6
STREAM_RESTART_BACKOFF_CAP_S = 60.0
FX_POLL_INTERVAL_SECONDS = 900
RECOVERY_RETRY_INTERVAL = timedelta(minutes=15)
WEEKEND_START_WEEKDAY = 5
DEFAULT_TICK_INTERVAL_S = 60.0
MS_PER_SECOND = 1_000
ALPACA_SOURCE_NAME = "alpaca"
DEGRADED_SOURCE_NAME = "degraded"

_LOAD_GROUP_SYMBOLS_SQL = """
SELECT g.code, g.symbol
FROM instrument_groups g
JOIN instruments i ON i.symbol = g.symbol
WHERE i.market = 'us'
  AND i.status = 'listed'
  AND g.code = ANY(%s)
ORDER BY g.symbol
"""

# BR-171: a symbol that left `US_UNIVERSE` stays sellable and valued while anyone holds it, so it
# keeps being polled (delayed) for as long as an international position in it is non-zero.
_LOAD_HELD_SYMBOLS_SQL = """
SELECT DISTINCT p.symbol
FROM positions p
JOIN paper_accounts a ON a.id = p.account_id
JOIN instruments i ON i.symbol = p.symbol
WHERE a.kind = 'international'
  AND i.market = 'us'
  AND i.status = 'listed'
  AND p.qty_available + p.qty_held + p.qty_pending > 0
ORDER BY p.symbol
"""


class SysBus(Protocol):
    def publish_sys(self, message: SessionEvent | ClockEvent | SourceSwitchEvent) -> int: ...


DelayedPollFn = Callable[[datetime, Sequence[str]], Awaitable[PollOutcome]]
FxPollFn = Callable[[datetime], Awaitable[object]]
StreamRunnerFn = Callable[[asyncio.Event], Awaitable[object]]
HeldSymbolsFn = Callable[[], Sequence[str]]


def load_held_us_symbols(conn: psycopg.Connection) -> list[str]:
    """Listed US symbols with a non-zero position on any international account (BR-171)."""
    return [str(row[0]) for row in conn.execute(_LOAD_HELD_SYMBOLS_SQL).fetchall()]


def load_us_baskets(conn: psycopg.Connection) -> tuple[list[str], list[str]]:
    """Return `(realtime_symbols, delayed_only_symbols)` for active US listed equities.

    Delayed-only symbols are the `US_UNIVERSE` members outside `US_REALTIME`, plus every held
    symbol that left the basket (BR-171).
    """
    rows = conn.execute(
        _LOAD_GROUP_SYMBOLS_SQL, ([US_UNIVERSE_GROUP, US_REALTIME_GROUP],)
    ).fetchall()
    universe: list[str] = []
    realtime_set: set[str] = set()
    realtime: list[str] = []
    for code, sym in rows:
        sym_str = str(sym)
        if code == US_REALTIME_GROUP:
            realtime.append(sym_str)
            realtime_set.add(sym_str)
        elif code == US_UNIVERSE_GROUP:
            universe.append(sym_str)
    delayed_only = [sym for sym in universe if sym not in realtime_set]
    delayed_set = set(delayed_only)
    for sym in load_held_us_symbols(conn):
        if sym not in realtime_set and sym not in delayed_set:
            delayed_only.append(sym)
    return realtime, sorted(delayed_only)


def resolve_us_realtime_mode(
    us_realtime_flag: bool, environ: Mapping[str, str]
) -> tuple[bool, str]:
    """Decide whether the Alpaca IEX WebSocket stream should start without exposing secrets."""
    key_id = environ.get("ALPACA_API_KEY", "").strip()
    secret = environ.get("ALPACA_API_SECRET", "").strip()
    missing: list[str] = []
    if not key_id:
        missing.append("ALPACA_API_KEY")
    if not secret:
        missing.append("ALPACA_API_SECRET")
    if missing:
        return False, f"running delayed-only: missing {' and '.join(missing)}"
    if not us_realtime_flag:
        return False, "running delayed-only (--us-realtime not set)"
    return True, "Alpaca IEX realtime stream enabled"


def _to_ms(moment: datetime) -> int:
    return int(moment.astimezone(UTC).timestamp() * MS_PER_SECOND)


def _next_sleep_s(now_utc: datetime, max_interval_s: float) -> float:
    seconds_to_next_min = 60.0 - now_utc.second - (now_utc.microsecond / 1_000_000.0)
    if seconds_to_next_min <= 0.0:
        seconds_to_next_min = 60.0
    return min(max_interval_s, seconds_to_next_min)


def _read_prev_status(valkey: redis.Redis) -> MarketStatus | None:
    raw = valkey.get(market_status_key(US_MARKET))
    if raw is None:
        return None
    text = raw.decode() if isinstance(raw, bytes) else str(raw)
    if text in ("open", "closed", "degraded"):
        return text  # type: ignore[return-value]
    return None


async def _safe_poll_delayed(
    poll_delayed: DelayedPollFn, now_utc: datetime, symbols: Sequence[str]
) -> PollOutcome | None:
    try:
        return await poll_delayed(now_utc, symbols)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("US delayed poll raised unexpected error: %s", exc)
        return None


def _delayed_poll_symbols(
    active_delayed: set[str],
    held_symbols: HeldSymbolsFn | None,
    realtime_symbols: Sequence[str],
) -> list[str]:
    """Symbols for this delayed cycle: the active set plus symbols held right now (BR-171)."""
    symbols = set(active_delayed)
    if held_symbols is not None:
        try:
            symbols.update(set(held_symbols()) - set(realtime_symbols))
        except Exception as exc:
            logger.warning("loading held US symbols failed; polling the basket only: %s", exc)
    return sorted(symbols)


async def _safe_poll_fx(poll_fx: FxPollFn, now_utc: datetime) -> None:
    try:
        await poll_fx(now_utc)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("FX poll raised unexpected error: %s", exc)


def _emit_switch(bus: SysBus, from_source: str, to_source: str, now_utc: datetime) -> None:
    bus.publish_sys(
        SourceSwitchEvent.model_validate(
            {
                "v": 1,
                "kind": "source_switch",
                "from": from_source,
                "to": to_source,
                "ts": _to_ms(now_utc),
            }
        )
    )


@dataclass(frozen=True, slots=True)
class _IngestDeps:
    clock: Callable[[], datetime]
    poll_delayed: DelayedPollFn
    poll_fx: FxPollFn
    session_lookup: SessionLookup
    freshness: Freshness
    bus: SysBus
    valkey: redis.Redis
    realtime_symbols: Sequence[str]
    held_symbols: HeldSymbolsFn | None


def delayed_slots_due(previous_check: datetime, now_utc: datetime) -> list[datetime]:
    """Delayed poll slots (minute 1, 16, 31, 46) in `(previous_check, now_utc]` (B4)."""
    slots: list[datetime] = []
    slot = floor_15(now_utc - DELAYED_SLOT_OFFSET) + DELAYED_SLOT_OFFSET
    while slot > previous_check:
        slots.append(slot)
        slot -= DELAYED_SLOT_INTERVAL
    return sorted(slots)


class _UsIngestLoop:
    """State of one `run_us_ingest` run: poll slots, the degraded state machine and the stream."""

    def __init__(
        self, deps: _IngestDeps, active_delayed: set[str], prev_status: MarketStatus | None
    ):
        self._deps = deps
        self._active_delayed = active_delayed
        self._prev_status = prev_status
        self._last_fx_slot: int | None = None
        self._last_slot_check: datetime | None = None
        self._last_failed_recovery_at: datetime | None = None

    def _now(self) -> datetime:
        return self._deps.clock().astimezone(UTC)

    def _poll_symbols(self) -> list[str]:
        return _delayed_poll_symbols(
            self._active_delayed, self._deps.held_symbols, self._deps.realtime_symbols
        )

    async def _poll_fx_if_due(self, now_utc: datetime) -> None:
        if now_utc.weekday() >= WEEKEND_START_WEEKDAY:
            return
        fx_slot = int(now_utc.timestamp()) // FX_POLL_INTERVAL_SECONDS
        if fx_slot != self._last_fx_slot:
            self._last_fx_slot = fx_slot
            await _safe_poll_fx(self._deps.poll_fx, now_utc)

    async def _poll_delayed_if_due(self, tick_start: datetime) -> tuple[bool, PollOutcome | None]:
        # Re-read the clock: a slow FX poll earlier in this tick must not hide a slot (B4). The
        # first check only counts a slot that began under a minute before the tick, so a restart
        # waits for the next slot as before.
        now_utc = self._now()
        previous = self._last_slot_check or tick_start - DELAYED_SLOT_OFFSET
        due = delayed_slots_due(previous, now_utc)
        self._last_slot_check = now_utc
        if not due:
            return False, None
        lookup = self._deps.session_lookup
        if delayed_poll_session(lookup, US_MARKET, now_utc) is None:
            for slot in due:
                if delayed_poll_session(lookup, US_MARKET, slot) is not None:
                    logger.warning(
                        "US delayed poll slot %s missed (now %s): its poll window has closed; "
                        "the nightly sync-us-daily back-fill must supply its bars",
                        slot.isoformat(),
                        now_utc.isoformat(),
                    )
            return False, None
        if now_utc - due[-1] >= DELAYED_SLOT_OFFSET:
            logger.info(
                "running US delayed poll late for slot(s) %s at %s",
                ", ".join(slot.isoformat() for slot in due),
                now_utc.isoformat(),
            )
        return True, await _safe_poll_delayed(
            self._deps.poll_delayed, now_utc, self._poll_symbols()
        )

    async def _recover_from_degraded(
        self,
        now_utc: datetime,
        session: SessionWindow,
        delayed: tuple[bool, PollOutcome | None],
    ) -> None:
        freshness = self._deps.freshness
        delayed_ran, delayed_outcome = delayed
        recovered_ok = False
        if delayed_ran:
            recovered_ok = delayed_outcome is not None and delayed_outcome.status in (
                "success",
                "partial",
            )
            if recovered_ok:
                self._last_failed_recovery_at = None
            elif freshness.has_recent_ok(US_MARKET, now_utc, session.opens_at):
                self._last_failed_recovery_at = now_utc
        elif freshness.has_recent_ok(US_MARKET, now_utc, session.opens_at) and (
            self._last_failed_recovery_at is None
            or (now_utc - self._last_failed_recovery_at) >= RECOVERY_RETRY_INTERVAL
        ):
            # Back-fill missing 15m bars BEFORE clearing `degraded`, throttled on fail.
            backfill = await _safe_poll_delayed(
                self._deps.poll_delayed, now_utc, self._poll_symbols()
            )
            recovered_ok = backfill is not None and backfill.status in ("success", "partial")
            self._last_failed_recovery_at = None if recovered_ok else now_utc
        if recovered_ok:
            new_status = freshness.market_status(US_MARKET, now_utc)
            if new_status == "open":
                _emit_switch(self._deps.bus, DEGRADED_SOURCE_NAME, ALPACA_SOURCE_NAME, now_utc)
                self._prev_status = "open"
            else:
                self._prev_status = new_status
        else:
            # Keep `market:us:status` degraded until 15m backfill actually succeeds.
            self._deps.valkey.set(market_status_key(US_MARKET), DEGRADED_SOURCE_NAME)

    async def tick(self) -> None:
        now_utc = self._now()
        session = self._deps.session_lookup(US_MARKET, now_utc)
        await self._poll_fx_if_due(now_utc)
        delayed = await self._poll_delayed_if_due(now_utc)
        freshness = self._deps.freshness
        if self._prev_status == "degraded":
            if session is None:
                self._prev_status = freshness.market_status(US_MARKET, now_utc)
                self._last_failed_recovery_at = None
            else:
                await self._recover_from_degraded(now_utc, session, delayed)
            return
        self._last_failed_recovery_at = None
        new_status = freshness.market_status(US_MARKET, now_utc)
        if new_status == "degraded":
            _emit_switch(self._deps.bus, ALPACA_SOURCE_NAME, DEGRADED_SOURCE_NAME, now_utc)
        self._prev_status = new_status


class _StreamSupervisor:
    """Runs the IEX stream task and restarts it with backoff after an unexpected crash (B1).

    `auth_failed`, `limit_fallback` and a cancelled task are final: the realtime symbols stay on
    the delayed poller (the free plan allows one connection, so no retry storm on 406).
    """

    def __init__(
        self,
        runner: StreamRunnerFn,
        stop: asyncio.Event,
        sleep: Callable[[float], Awaitable[None]],
    ) -> None:
        self._runner = runner
        self._stop = stop
        self._sleep = sleep
        self._delays = backoff_delays(cap=STREAM_RESTART_BACKOFF_CAP_S)
        self._finished = False
        self._task: asyncio.Task[object] = asyncio.create_task(self._run_after(0.0))

    async def _run_after(self, delay_s: float) -> object:
        if delay_s > 0:
            await wait_or_stop(self._sleep, delay_s, self._stop)
        if self._stop.is_set():
            return "stopped"
        return await self._runner(self._stop)

    def check(self) -> bool:
        """Handle a finished task; True when the realtime symbols must fall back to delayed."""
        if self._finished or not self._task.done():
            return False
        if self._task.cancelled():
            logger.warning("US realtime stream task was cancelled; keeping delayed poller alive")
            self._finished = True
            return True
        stream_exc = self._task.exception()
        if stream_exc is not None:
            delay_s = next(self._delays)
            logger.error(
                "US realtime stream task failed (%r); restarting it in %.0f s, "
                "delayed poller covers the symbols meanwhile",
                stream_exc,
                delay_s,
                exc_info=stream_exc,
            )
            self._task = asyncio.create_task(self._run_after(delay_s))
            return True
        logger.warning(
            "US realtime stream ended (%s); keeping delayed poller alive", self._task.result()
        )
        self._finished = True
        return True

    async def shutdown(self) -> None:
        if self._task.done():
            return
        try:
            await asyncio.wait_for(self._task, timeout=5.0)
        except TimeoutError:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            logger.warning("US realtime stream exited with error during shutdown: %s", exc)


def _error_backoff_s(consecutive_errors: int, max_interval_s: float) -> float:
    # The exponent is capped so a long outage never overflows the float.
    exponent = min(consecutive_errors - 1, TICK_ERROR_BACKOFF_MAX_EXPONENT)
    backoff_s: float = TICK_ERROR_BACKOFF_BASE_S * 2.0**exponent
    return min(max_interval_s, backoff_s)


async def run_us_ingest(
    *,
    clock: Callable[[], datetime],
    sleep: Callable[[float], Awaitable[None]],
    poll_delayed: DelayedPollFn,
    poll_fx: FxPollFn,
    session_lookup: SessionLookup,
    freshness: Freshness,
    bus: SysBus,
    valkey: redis.Redis,
    realtime_symbols: Sequence[str] = (),
    delayed_symbols: Sequence[str] = (),
    active_delayed_symbols: set[str] | None = None,
    stream_runner: StreamRunnerFn | None = None,
    held_symbols: HeldSymbolsFn | None = None,
    stop_event: asyncio.Event | None = None,
    tick_interval_s: float = DEFAULT_TICK_INTERVAL_S,
    max_ticks: int | None = None,
) -> None:
    """Coordinate US delayed 15m polls, weekday 15m FX polls, IEX stream, and degraded mode."""
    stop = stop_event or asyncio.Event()
    active_delayed = (
        active_delayed_symbols
        if active_delayed_symbols is not None
        else set(delayed_symbols) | set(realtime_symbols)
    )
    active_delayed.update(delayed_symbols)
    if stream_runner is None:
        active_delayed.update(realtime_symbols)

    stream_stop = asyncio.Event()
    stream = (
        _StreamSupervisor(stream_runner, stream_stop, sleep) if stream_runner is not None else None
    )

    deps = _IngestDeps(
        clock=clock,
        poll_delayed=poll_delayed,
        poll_fx=poll_fx,
        session_lookup=session_lookup,
        freshness=freshness,
        bus=bus,
        valkey=valkey,
        realtime_symbols=realtime_symbols,
        held_symbols=held_symbols,
    )
    loop: _UsIngestLoop | None = None
    consecutive_errors = 0
    ticks = 0

    try:
        while not stop.is_set():
            try:
                if loop is None:
                    loop = _UsIngestLoop(deps, active_delayed, _read_prev_status(valkey))
                if stream is not None and stream.check():
                    active_delayed.update(realtime_symbols)
                    freshness.mark_delayed(realtime_symbols)
                await loop.tick()
                consecutive_errors = 0
                # Measured after the work, so a slow tick does not push the next one a minute late.
                delay_s = _next_sleep_s(clock().astimezone(UTC), tick_interval_s)
            except Exception as exc:
                # B6: a DB or Valkey blip costs one tick, not the process (and its IEX connection).
                consecutive_errors += 1
                delay_s = _error_backoff_s(consecutive_errors, tick_interval_s)
                logger.error(
                    "ingest-us tick failed (%d in a row), retrying in %.0f s: %r",
                    consecutive_errors,
                    delay_s,
                    exc,
                    exc_info=exc,
                )
            ticks += 1
            if max_ticks is not None and ticks >= max_ticks:
                break
            await wait_or_stop(sleep, delay_s, stop)
    finally:
        stream_stop.set()
        if stream is not None:
            await stream.shutdown()

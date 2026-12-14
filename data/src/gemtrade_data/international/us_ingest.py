"""Orchestration loop for `ingest-us` (delayed 15m poll, FX poll, IEX stream, degraded mode)."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable, Mapping, Sequence
from datetime import UTC, datetime, timedelta
from typing import Protocol

import psycopg
import redis

from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, SourceSwitchEvent
from gemtrade_data.international.alpaca_client import wait_or_stop
from gemtrade_data.international.delayed_poller import PollOutcome, delayed_poll_session
from gemtrade_data.international.freshness import (
    Freshness,
    MarketStatus,
    SessionLookup,
    market_status_key,
)
from gemtrade_data.international.seed import US_REALTIME_GROUP, US_UNIVERSE_GROUP
from gemtrade_data.international.symbols import US_MARKET

logger = logging.getLogger(__name__)

DELAYED_POLL_MINUTES = frozenset({1, 16, 31, 46})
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

    async def _run_stream() -> object:
        assert stream_runner is not None
        return await stream_runner(stream_stop)

    stream_task: asyncio.Task[object] | None = (
        asyncio.create_task(_run_stream()) if stream_runner else None
    )

    prev_status = _read_prev_status(valkey)
    last_delayed_slot: tuple[int, int, int, int, int] | None = None
    last_fx_slot: int | None = None
    last_failed_recovery_at: datetime | None = None
    stream_handled = False
    ticks = 0

    try:
        while not stop.is_set():
            if stream_task is not None and stream_task.done() and not stream_handled:
                stream_handled = True
                if stream_task.cancelled():
                    logger.warning(
                        "US realtime stream task was cancelled; keeping delayed poller alive"
                    )
                elif (stream_exc := stream_task.exception()) is not None:
                    logger.error(
                        "US realtime stream task failed (%r); keeping delayed poller alive",
                        stream_exc,
                        exc_info=stream_exc,
                    )
                active_delayed.update(realtime_symbols)
                freshness.mark_delayed(realtime_symbols)

            now_utc = clock().astimezone(UTC)
            session = session_lookup(US_MARKET, now_utc)

            if now_utc.weekday() < WEEKEND_START_WEEKDAY:
                fx_slot = int(now_utc.timestamp()) // FX_POLL_INTERVAL_SECONDS
                if fx_slot != last_fx_slot:
                    last_fx_slot = fx_slot
                    await _safe_poll_fx(poll_fx, now_utc)

            delayed_outcome: PollOutcome | None = None
            delayed_ran = False
            poll_session = delayed_poll_session(session_lookup, US_MARKET, now_utc)
            if poll_session is not None and now_utc.minute in DELAYED_POLL_MINUTES:
                slot = (now_utc.year, now_utc.month, now_utc.day, now_utc.hour, now_utc.minute)
                if slot != last_delayed_slot:
                    last_delayed_slot = slot
                    delayed_outcome = await _safe_poll_delayed(
                        poll_delayed,
                        now_utc,
                        _delayed_poll_symbols(active_delayed, held_symbols, realtime_symbols),
                    )
                    delayed_ran = True

            if prev_status == "degraded":
                if session is None:
                    prev_status = freshness.market_status(US_MARKET, now_utc)
                    last_failed_recovery_at = None
                else:
                    recovered_ok = False
                    if delayed_ran:
                        recovered_ok = delayed_outcome is not None and delayed_outcome.status in (
                            "success",
                            "partial",
                        )
                        if recovered_ok:
                            last_failed_recovery_at = None
                        elif freshness.has_recent_ok(US_MARKET, now_utc, session.opens_at):
                            last_failed_recovery_at = now_utc
                    elif freshness.has_recent_ok(US_MARKET, now_utc, session.opens_at) and (
                        last_failed_recovery_at is None
                        or (now_utc - last_failed_recovery_at) >= RECOVERY_RETRY_INTERVAL
                    ):
                        # Back-fill missing 15m bars BEFORE clearing `degraded`, throttled on fail.
                        backfill = await _safe_poll_delayed(
                            poll_delayed,
                            now_utc,
                            _delayed_poll_symbols(active_delayed, held_symbols, realtime_symbols),
                        )
                        recovered_ok = backfill is not None and backfill.status in (
                            "success",
                            "partial",
                        )
                        last_failed_recovery_at = None if recovered_ok else now_utc
                    if recovered_ok:
                        new_status = freshness.market_status(US_MARKET, now_utc)
                        if new_status == "open":
                            _emit_switch(bus, DEGRADED_SOURCE_NAME, ALPACA_SOURCE_NAME, now_utc)
                            prev_status = "open"
                        else:
                            prev_status = new_status
                    else:
                        # Keep `market:us:status` degraded until 15m backfill actually succeeds.
                        valkey.set(market_status_key(US_MARKET), DEGRADED_SOURCE_NAME)
            else:
                last_failed_recovery_at = None
                new_status = freshness.market_status(US_MARKET, now_utc)
                if new_status == "degraded":
                    _emit_switch(bus, ALPACA_SOURCE_NAME, DEGRADED_SOURCE_NAME, now_utc)
                prev_status = new_status

            ticks += 1
            if max_ticks is not None and ticks >= max_ticks:
                break
            await wait_or_stop(sleep, _next_sleep_s(now_utc, tick_interval_s), stop)
    finally:
        stream_stop.set()
        if stream_task is not None and not stream_task.done():
            try:
                await asyncio.wait_for(stream_task, timeout=5.0)
            except TimeoutError:
                stream_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await stream_task
            except asyncio.CancelledError:
                pass
            except Exception as exc:
                logger.warning("US realtime stream exited with error during shutdown: %s", exc)

"""US 15-minute SIP delayed poller (F-31, RF6, RF7, BR-174..176)."""

from __future__ import annotations

import json
import logging
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal, Protocol

import redis

from gemtrade_data.adapters.base import SourceAuthError, SourceRateLimited, SourceUnavailable
from gemtrade_data.contracts._generated import BarEvent, Quote, Session
from gemtrade_data.international.alpaca_client import MAX_SYMBOLS_PER_REQUEST, AlpacaBar
from gemtrade_data.international.freshness import (
    FreshnessClass,
    MarketStatus,
    SessionLookup,
    SessionWindow,
    is_in_session,
)
from gemtrade_data.international.symbols import US_MARKET
from gemtrade_data.international.us_bars_repo import DelayedBarRow, SessionBarSummary
from gemtrade_data.marketdata.bus import BusFullError
from gemtrade_data.realtime.quote_book import change_pct

logger = logging.getLogger(__name__)

BAR_INTERVAL = timedelta(minutes=15)
DELAY_WINDOW = timedelta(minutes=15)
# A session's last bar (closes_at - 15 min) is 15 minutes old at closes_at + 30 min, so polls keep
# running that long after the close (C1, BR-175, BR-187).
POST_CLOSE_POLL_WINDOW = DELAY_WINDOW + BAR_INTERVAL
BAR_INTERVAL_SECONDS = 900
MS_PER_SECOND = 1_000
BARS_15M_STREAM = "md:bars:15m"
BARS_15M_STREAM_MAXLEN = 1_000_000


class PartialBarsError(SourceUnavailable):
    """A batch where some symbols failed: `bars` holds the successes, `failed` the rest.

    Raised by per-symbol sources (Yahoo); the poller stores the successes and marks only the
    failed symbols, so one bad symbol does not lose a whole market's bars.
    """

    def __init__(self, bars: dict[str, list[AlpacaBar]], failed: Sequence[str]) -> None:
        super().__init__(f"delayed bars failed for {len(failed)} symbol(s): {', '.join(failed)}")
        self.bars = bars
        self.failed = tuple(failed)


class AlpacaBarClient(Protocol):
    async def bars(
        self,
        symbols: Sequence[str],
        timeframe: str,
        start: datetime,
        end: datetime,
        feed: str = "sip",
    ) -> dict[str, list[AlpacaBar]]: ...


class UsBarsStore(Protocol):
    def session_for(self, market: str, moment: datetime) -> SessionWindow | None: ...

    def last_bar_times(self, symbols: Sequence[str]) -> dict[str, datetime]: ...

    def upsert_bars(self, bars: Sequence[DelayedBarRow]) -> list[DelayedBarRow]: ...

    def session_summaries(
        self, symbols: Sequence[str], opens_at: datetime, closes_at: datetime
    ) -> dict[str, SessionBarSummary]: ...


class DelayedUpdatesBus(Protocol):
    def publish_updates(
        self,
        new_bars: Sequence[DelayedBarRow],
        summaries: dict[str, SessionBarSummary],
    ) -> None: ...


class FreshnessTracker(Protocol):
    def mark_success(
        self,
        sym: str,
        cls: FreshnessClass,
        as_of: datetime,
        *,
        at: datetime | None = None,
    ) -> None: ...

    def record_poll_ok(self, sym: str, at: datetime) -> None: ...

    def mark_failure(self, sym: str) -> int: ...

    def market_status(self, market: str, now: datetime) -> MarketStatus: ...


@dataclass(frozen=True, slots=True)
class PollOutcome:
    """Result summary of one `poll_delayed` cycle."""

    status: Literal["success", "partial", "failed", "closed"]
    requested: int
    bars_fetched: int
    bars_written: int
    symbols_ok: int
    symbols_failed: int
    market_status: MarketStatus


def floor_15(moment: datetime) -> datetime:
    """Round `moment` down to the start of its 15-minute UTC bucket."""
    utc = moment.astimezone(UTC)
    epoch_s = int(utc.timestamp())
    floored_s = epoch_s - (epoch_s % BAR_INTERVAL_SECONDS)
    return datetime.fromtimestamp(floored_s, tz=UTC)


def bar15_channel(sym: str) -> str:
    return f"bar15:{sym}"


def _to_ms(moment: datetime) -> int:
    return int(moment.astimezone(UTC).timestamp() * MS_PER_SECOND)


def _bar_tuple(bar: DelayedBarRow) -> list[int]:
    return [_to_ms(bar.ts), bar.open, bar.high, bar.low, bar.close, bar.volume]


def _bar15_event(bar: DelayedBarRow) -> BarEvent:
    return BarEvent.model_validate(
        {"v": 1, "sym": bar.symbol, "b": _bar_tuple(bar), "closed": True}
    )


def _delayed_quote(summary: SessionBarSummary, session: Session = Session.CONT) -> Quote:
    ref = 0
    chg = 0
    return Quote.model_validate(
        {
            "v": 1,
            "sym": summary.symbol,
            "ts": _to_ms(summary.last_ts + BAR_INTERVAL),
            "px": summary.close,
            "ref": ref,
            "ceil": 0,
            "floor": 0,
            "open": summary.open,
            "high": summary.high,
            "low": summary.low,
            "chg": chg,
            "chgPct": change_pct(chg, ref),
            "vol": summary.volume,
            "bid": [],
            "ask": [],
            "session": session,
        }
    )


class DelayedBarBus:
    """Writes new 15m bars to `md:bars:15m`, `bar15:{sym}`, and `quote:{sym}` in one MULTI."""

    def __init__(
        self,
        client: redis.Redis,
        stream: str = BARS_15M_STREAM,
        maxlen: int = BARS_15M_STREAM_MAXLEN,
        *,
        approximate: bool = True,
    ) -> None:
        self._client = client
        self._stream = stream
        self._maxlen = maxlen
        self._approximate = approximate

    def publish_updates(
        self,
        new_bars: Sequence[DelayedBarRow],
        summaries: dict[str, SessionBarSummary],
    ) -> None:
        if not new_bars and not summaries:
            return
        pipe = self._client.pipeline(transaction=True)
        for bar in new_bars:
            pipe.xadd(
                self._stream,
                {
                    "v": "1",
                    "sym": bar.symbol,
                    "b": json.dumps(_bar_tuple(bar)),
                    "closed": "true",
                },
                maxlen=self._maxlen,
                approximate=self._approximate,
            )
            pipe.publish(bar15_channel(bar.symbol), _bar15_event(bar).model_dump_json())
        for sym, summary in summaries.items():
            pipe.hset(f"quote:{sym}", "json", _delayed_quote(summary).model_dump_json())
        try:
            pipe.execute()
        except redis.ResponseError as exc:
            if str(exc).upper().startswith("OOM"):
                raise BusFullError(
                    "Valkey refused the write: maxmemory reached (noeviction). "
                    f"Trim the stream with `XTRIM {self._stream} MAXLEN 0` or raise maxmemory."
                ) from exc
            raise


def delayed_poll_session(lookup: SessionLookup, market: str, now: datetime) -> SessionWindow | None:
    """The session whose delayed bars are still due: open now, or closed under 30 minutes ago."""
    now_utc = now.astimezone(UTC)
    return lookup(market, now_utc) or lookup(market, now_utc - POST_CLOSE_POLL_WINDOW)


def _as_bus(bus: redis.Redis | DelayedUpdatesBus) -> DelayedUpdatesBus:
    return DelayedBarBus(bus) if isinstance(bus, redis.Redis) else bus


def _group_batches(
    symbols: Sequence[str],
    last_bars: dict[str, datetime],
    opens_at: datetime,
    end: datetime,
) -> list[tuple[datetime, list[str]]]:
    by_start: dict[datetime, list[str]] = {}
    for sym in symbols:
        # A last bar from an earlier session would pull that evening's after-hours and this
        # morning's pre-market bars (B3): never request before the session opens.
        start = max(last_bars.get(sym, opens_at), opens_at)
        if start <= end:
            by_start.setdefault(start, []).append(sym)
    batches: list[tuple[datetime, list[str]]] = []
    for start_ts in sorted(by_start):
        group = by_start[start_ts]
        for idx in range(0, len(group), MAX_SYMBOLS_PER_REQUEST):
            batches.append((start_ts, group[idx : idx + MAX_SYMBOLS_PER_REQUEST]))
    return batches


def _filter_closed_delayed(
    sym: str,
    bars: Sequence[AlpacaBar],
    start_ts: datetime,
    cutoff: datetime,
    session: SessionWindow,
) -> list[DelayedBarRow]:
    """Closed regular-session bars only: start in `[opens_at, closes_at)`, end by `cutoff`."""
    rows: list[DelayedBarRow] = []
    for bar in bars:
        bar_ts = bar.ts.astimezone(UTC)
        if bar_ts < start_ts or not is_in_session(session, bar_ts):
            continue
        if bar_ts + BAR_INTERVAL > cutoff:
            continue
        rows.append(
            DelayedBarRow(
                symbol=sym,
                ts=bar_ts,
                open=bar.open,
                high=bar.high,
                low=bar.low,
                close=bar.close,
                volume=bar.volume,
            )
        )
    rows.sort(key=lambda r: r.ts)
    return rows


def _poll_status(symbols_ok: int, symbols_failed: int) -> Literal["success", "partial", "failed"]:
    if symbols_failed == 0:
        return "success"
    if symbols_ok == 0:
        return "failed"
    return "partial"


async def _poll_session_bars(
    now_utc: datetime,
    session: SessionWindow,
    *,
    client: AlpacaBarClient,
    repo: UsBarsStore,
    freshness: FreshnessTracker,
    bus: redis.Redis | DelayedUpdatesBus,
    symbols: Sequence[str],
    last_bars: dict[str, datetime],
    cutoff: datetime,
    market: str,
    feed: str,
    timeframe: str,
) -> PollOutcome:
    unique_symbols = list(dict.fromkeys(symbols))
    if not unique_symbols:
        m_status = freshness.market_status(market, now_utc)
        return PollOutcome(
            status="success",
            requested=0,
            bars_fetched=0,
            bars_written=0,
            symbols_ok=0,
            symbols_failed=0,
            market_status=m_status,
        )

    end = floor_15(cutoff)
    batches = _group_batches(unique_symbols, last_bars, session.opens_at, end)
    bar_bus = _as_bus(bus)

    bars_fetched = 0
    bars_written = 0
    symbols_ok = 0
    symbols_failed = 0
    requested = sum(len(batch) for _, batch in batches)

    for start_ts, requested_batch in batches:
        batch = requested_batch
        try:
            fetched = await client.bars(batch, timeframe, start_ts, end, feed)
        except PartialBarsError as exc:
            for sym in exc.failed:
                freshness.mark_failure(sym)
            symbols_failed += len(exc.failed)
            fetched = exc.bars
            batch = [sym for sym in requested_batch if sym not in exc.failed]
        except SourceAuthError:
            for sym in batch:
                freshness.mark_failure(sym)
            freshness.market_status(market, now_utc)
            raise
        except (SourceRateLimited, SourceUnavailable) as exc:
            logger.warning("delayed poll batch failed (%d symbols): %s", len(batch), exc)
            for sym in batch:
                freshness.mark_failure(sym)
            symbols_failed += len(batch)
            continue

        eligible_by_sym: dict[str, list[DelayedBarRow]] = {}
        all_rows: list[DelayedBarRow] = []
        for sym in batch:
            filtered = _filter_closed_delayed(sym, fetched.get(sym, ()), start_ts, cutoff, session)
            eligible_by_sym[sym] = filtered
            all_rows.extend(filtered)

        bars_fetched += len(all_rows)
        written = repo.upsert_bars(all_rows)
        if written:
            written_syms = list(dict.fromkeys(b.symbol for b in written))
            summaries = repo.session_summaries(written_syms, session.opens_at, session.closes_at)
            bar_bus.publish_updates(written, summaries)
            bars_written += len(written)

        for sym in batch:
            sym_bars = eligible_by_sym[sym]
            if sym_bars:
                freshness.mark_success(sym, "delayed", sym_bars[-1].ts + BAR_INTERVAL, at=now_utc)
            elif sym in last_bars:
                freshness.mark_success(sym, "delayed", last_bars[sym] + BAR_INTERVAL, at=now_utc)
            else:
                freshness.record_poll_ok(sym, now_utc)
        symbols_ok += len(batch)

    m_status = freshness.market_status(market, now_utc)
    return PollOutcome(
        status=_poll_status(symbols_ok, symbols_failed),
        requested=requested,
        bars_fetched=bars_fetched,
        bars_written=bars_written,
        symbols_ok=symbols_ok,
        symbols_failed=symbols_failed,
        market_status=m_status,
    )


async def poll_delayed(
    now: datetime,
    *,
    client: AlpacaBarClient,
    repo: UsBarsStore,
    freshness: FreshnessTracker,
    bus: redis.Redis | DelayedUpdatesBus,
    symbols: Sequence[str],
    market: str = US_MARKET,
    feed: str = "sip",
    timeframe: str = "15Min",
) -> PollOutcome:
    """Poll 15-minute SIP delayed bars of the regular session and publish closed bars.

    Polls continue for 30 minutes after `closes_at` (early closes included) with the cutoff capped
    at `closes_at`, so the session's last two bars are stored live and nothing after the close is.
    """
    now_utc = now.astimezone(UTC)
    session = delayed_poll_session(repo.session_for, market, now_utc)
    if session is None:
        m_status = freshness.market_status(market, now_utc)
        return PollOutcome(
            status="closed",
            requested=0,
            bars_fetched=0,
            bars_written=0,
            symbols_ok=0,
            symbols_failed=0,
            market_status=m_status,
        )

    unique_symbols = list(dict.fromkeys(symbols))
    last_bars = repo.last_bar_times(unique_symbols) if unique_symbols else {}
    return await _poll_session_bars(
        now_utc,
        session,
        client=client,
        repo=repo,
        freshness=freshness,
        bus=bus,
        symbols=unique_symbols,
        last_bars=last_bars,
        cutoff=min(now_utc - DELAY_WINDOW, session.closes_at.astimezone(UTC)),
        market=market,
        feed=feed,
        timeframe=timeframe,
    )


async def backfill_delayed_session(
    session: SessionWindow,
    *,
    now: datetime,
    client: AlpacaBarClient,
    repo: UsBarsStore,
    freshness: FreshnessTracker,
    bus: redis.Redis | DelayedUpdatesBus,
    symbols: Sequence[str],
    market: str = US_MARKET,
    feed: str = "sip",
    timeframe: str = "15Min",
) -> PollOutcome:
    """Back-fill any missing 15-minute delayed bars across a closed regular session."""
    return await _poll_session_bars(
        now.astimezone(UTC),
        session,
        client=client,
        repo=repo,
        freshness=freshness,
        bus=bus,
        symbols=symbols,
        last_bars={},
        cutoff=session.closes_at.astimezone(UTC),
        market=market,
        feed=feed,
        timeframe=timeframe,
    )

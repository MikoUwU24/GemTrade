"""Replay a recorded US session into the same Valkey streams `ingest-us` writes (F-31, P9.1)."""

from __future__ import annotations

import json
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Literal, Protocol

import redis
from pydantic import BaseModel, ConfigDict, Field, field_validator

from gemtrade_data.international.alpaca_stream import RealtimeBarsStore, publish_1m_bars
from gemtrade_data.international.delayed_poller import BAR_INTERVAL, DelayedBarBus
from gemtrade_data.international.freshness import Freshness
from gemtrade_data.international.fx_poller import FxRateRow, FxRatesStore
from gemtrade_data.international.symbols import is_us_symbol
from gemtrade_data.international.us_bars_repo import DelayedBarRow, SessionBarSummary
from gemtrade_data.realtime.bars_repo import Bar1mRow

FIXTURE_VERSION = 1
ONE_MINUTE = timedelta(minutes=1)
FX_SOURCE = "replay"


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class FixtureBar(_Model):
    """One OHLCV bar in integer cents; `ts` is the bar start in UTC."""

    sym: str
    ts: datetime
    open: int = Field(gt=0)
    high: int = Field(gt=0)
    low: int = Field(gt=0)
    close: int = Field(gt=0)
    volume: int = Field(ge=0)

    @field_validator("sym")
    @classmethod
    def _us_symbol(cls, value: str) -> str:
        if not is_us_symbol(value):
            raise ValueError(f"{value!r} is not a .US symbol")
        return value

    @field_validator("ts")
    @classmethod
    def _aware(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            raise ValueError("bar ts must carry a UTC offset")
        return value.astimezone(UTC)


class FixtureFxRate(_Model):
    pair: Literal["EURUSD", "GBPUSD", "USDJPY"]
    ts: datetime
    rate: Decimal = Field(gt=0)


class UsReplayFixture(_Model):
    """A US session: realtime 1m bars, delayed 15m bars and FX rates."""

    version: Literal[1]
    bars_1m: list[FixtureBar] = Field(default_factory=list)
    bars_15m: list[FixtureBar] = Field(default_factory=list)
    fx_rates: list[FixtureFxRate] = Field(default_factory=list)


class DelayedBarsWriter(Protocol):
    def upsert_bars(self, bars: Sequence[DelayedBarRow]) -> object: ...


@dataclass(frozen=True, slots=True)
class ReplayReport:
    bars_1m: int
    bars_15m: int
    fx_rates: int


def load_fixture(path: Path) -> UsReplayFixture:
    return UsReplayFixture.model_validate(json.loads(path.read_text(encoding="utf-8")))


def _summaries(
    bars: Sequence[FixtureBar], *, bar_length: timedelta
) -> dict[str, SessionBarSummary]:
    """Session summary per symbol; `last_ts` is shifted so `last_ts + 15m` equals the bar end."""
    by_symbol: dict[str, list[FixtureBar]] = defaultdict(list)
    for bar in sorted(bars, key=lambda item: item.ts):
        by_symbol[bar.sym].append(bar)
    return {
        sym: SessionBarSummary(
            symbol=sym,
            open=group[0].open,
            high=max(item.high for item in group),
            low=min(item.low for item in group),
            close=group[-1].close,
            volume=sum(item.volume for item in group),
            last_ts=group[-1].ts + bar_length - BAR_INTERVAL,
        )
        for sym, group in by_symbol.items()
    }


def _replay_1m(
    fixture: UsReplayFixture,
    valkey: redis.Redis,
    freshness: Freshness,
    store: RealtimeBarsStore | None,
) -> None:
    rows = [
        Bar1mRow(bar.sym, bar.ts, bar.open, bar.high, bar.low, bar.close, bar.volume)
        for bar in sorted(fixture.bars_1m, key=lambda item: item.ts)
    ]
    if not rows:
        return
    if store is not None:
        store.upsert_bars_1m(rows)
    publish_1m_bars(valkey, rows)
    DelayedBarBus(valkey).publish_updates([], _summaries(fixture.bars_1m, bar_length=ONE_MINUTE))
    for row in rows:
        end = row.ts + ONE_MINUTE
        freshness.mark_success(row.symbol, "realtime", end, at=end)


def _replay_15m(
    fixture: UsReplayFixture,
    valkey: redis.Redis,
    freshness: Freshness,
    store: DelayedBarsWriter | None,
) -> None:
    rows = [
        DelayedBarRow(bar.sym, bar.ts, bar.open, bar.high, bar.low, bar.close, bar.volume)
        for bar in sorted(fixture.bars_15m, key=lambda item: item.ts)
    ]
    if not rows:
        return
    if store is not None:
        store.upsert_bars(rows)
    DelayedBarBus(valkey).publish_updates(
        rows, _summaries(fixture.bars_15m, bar_length=BAR_INTERVAL)
    )
    for row in rows:
        end = row.ts + BAR_INTERVAL
        freshness.mark_success(row.symbol, "delayed", end, at=end)


def replay_us(
    fixture: UsReplayFixture,
    *,
    valkey: redis.Redis,
    freshness: Freshness,
    bars_1m_store: RealtimeBarsStore | None = None,
    delayed_store: DelayedBarsWriter | None = None,
    fx_store: FxRatesStore | None = None,
) -> ReplayReport:
    """Write the fixture through `ingest-us` publishers; without stores only Valkey is written."""
    _replay_1m(fixture, valkey, freshness, bars_1m_store)
    _replay_15m(fixture, valkey, freshness, delayed_store)
    if fx_store is not None:
        for rate in sorted(fixture.fx_rates, key=lambda item: item.ts):
            fx_store.upsert_rate(
                FxRateRow(rate.pair, rate.ts.astimezone(UTC), rate.rate, FX_SOURCE)
            )
    return ReplayReport(
        bars_1m=len(fixture.bars_1m),
        bars_15m=len(fixture.bars_15m),
        fx_rates=len(fixture.fx_rates) if fx_store is not None else 0,
    )

from __future__ import annotations

import asyncio
import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from gemtrade_data.adapters.base import SourceSymbolError, SourceUnavailable
from gemtrade_data.international.delayed_poller import PartialBarsError, poll_delayed
from gemtrade_data.international.freshness import FreshnessClass, MarketStatus, SessionWindow
from gemtrade_data.international.markets import INTERNATIONAL_MARKETS
from gemtrade_data.international.us_bars_repo import DelayedBarRow, SessionBarSummary
from gemtrade_data.international.yahoo_client import YahooChart, parse_chart
from gemtrade_data.international.yahoo_delayed_source import YahooDelayedSource

FIXTURES = Path(__file__).parent / "fixtures" / "yahoo"
XETRA_OPEN = datetime(2031, 3, 3, 8, 0, tzinfo=UTC)
XETRA_CLOSE = datetime(2031, 3, 3, 16, 30, tzinfo=UTC)
WINDOW_END = datetime(2031, 3, 3, 9, 0, tzinfo=UTC)


def _payload(name: str) -> dict[str, Any]:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))  # type: ignore[no-any-return]


class _FakeYahoo:
    """Serves fixture payloads per Yahoo symbol; a symbol mapped to an exception raises it."""

    def __init__(self, payloads: dict[str, dict[str, Any] | Exception]) -> None:
        self._payloads = payloads
        self.requested: list[tuple[str, str, int]] = []

    async def chart(
        self,
        symbol: str,
        *,
        interval: str = "1d",
        range_str: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
        events: str | None = None,
        price_scale: int = 2,
    ) -> YahooChart:
        del range_str, start, end, events
        self.requested.append((symbol, interval, price_scale))
        payload = self._payloads[symbol]
        if isinstance(payload, Exception):
            raise payload
        return parse_chart(payload, price_scale=price_scale)


class _Sleeps:
    def __init__(self) -> None:
        self.calls: list[float] = []

    async def __call__(self, seconds: float) -> None:
        self.calls.append(seconds)


def _source(
    payloads: dict[str, dict[str, Any] | Exception], market: str
) -> tuple[YahooDelayedSource, _FakeYahoo, _Sleeps]:
    fake = _FakeYahoo(payloads)
    sleeps = _Sleeps()
    return YahooDelayedSource(fake, INTERNATIONAL_MARKETS[market], sleep=sleeps), fake, sleeps


def test_xetra_bars_come_back_in_euro_cents() -> None:
    source, fake, _ = _source({"SAP.DE": _payload("chart_15m_sap_de.json")}, "xetra")
    bars = asyncio.run(source.bars(["SAP.DE"], "15m", XETRA_OPEN, WINDOW_END, "sip"))
    assert [bar.ts for bar in bars["SAP.DE"]] == [
        XETRA_OPEN + timedelta(minutes=15 * i) for i in range(4)
    ]
    assert (bars["SAP.DE"][0].open, bars["SAP.DE"][0].volume) == (21_055, 12_000)
    assert fake.requested == [("SAP.DE", "15m", 2)]


def test_lse_pence_become_hundredths_of_a_penny() -> None:
    source, _, _ = _source({"VOD.L": _payload("chart_15m_vod_l.json")}, "lse")
    bars = asyncio.run(source.bars(["VOD.L"], "15m", XETRA_OPEN, WINDOW_END, "sip"))
    assert bars["VOD.L"][0].open == 7_012
    assert bars["VOD.L"][1].high == 123_450


def test_lse_payload_quoted_in_pounds_is_rejected(caplog: pytest.LogCaptureFixture) -> None:
    source, _, _ = _source({"VOD.L": _payload("chart_15m_vod_l_pounds.json")}, "lse")
    with pytest.raises(SourceUnavailable, match=r"every symbol: VOD\.L"):
        asyncio.run(source.bars(["VOD.L"], "15m", XETRA_OPEN, WINDOW_END, "sip"))
    assert "expected GBp" in caplog.text


def test_dollar_quoted_lse_line_is_accepted_and_a_pence_payload_refused(
    caplog: pytest.LogCaptureFixture,
) -> None:
    payload = _payload("chart_15m_vod_l.json")
    payload["chart"]["result"][0]["meta"]["currency"] = "USD"
    source, _, _ = _source({"CPG.L": payload}, "lse")
    bars = asyncio.run(source.bars(["CPG.L"], "15m", XETRA_OPEN, WINDOW_END, "sip"))
    assert bars["CPG.L"][0].open == 7_012

    source, _, _ = _source({"CPG.L": _payload("chart_15m_vod_l.json")}, "lse")
    with pytest.raises(SourceUnavailable, match=r"every symbol: CPG\.L"):
        asyncio.run(source.bars(["CPG.L"], "15m", XETRA_OPEN, WINDOW_END, "sip"))
    assert "expected USD" in caplog.text


def test_tse_bars_come_back_in_tenths_of_a_yen() -> None:
    source, fake, _ = _source({"7203.T": _payload("chart_15m_7203_t.json")}, "tse")
    tse_open = datetime(2031, 3, 3, 0, 0, tzinfo=UTC)
    bars = asyncio.run(
        source.bars(["7203.T"], "15m", tse_open, tse_open + timedelta(hours=1), "sip")
    )
    assert bars["7203.T"][0].open == 28_345
    assert fake.requested == [("7203.T", "15m", 1)]


def test_one_failing_symbol_keeps_the_others_and_paces_requests() -> None:
    source, _, sleeps = _source(
        {"SAP.DE": _payload("chart_15m_sap_de.json"), "BAD.DE": SourceSymbolError("not found")},
        "xetra",
    )
    with pytest.raises(PartialBarsError) as caught:
        asyncio.run(source.bars(["SAP.DE", "BAD.DE"], "15m", XETRA_OPEN, WINDOW_END, "sip"))
    assert set(caught.value.bars) == {"SAP.DE"}
    assert caught.value.failed == ("BAD.DE",)
    assert sleeps.calls == [1.0]


def test_every_symbol_failing_is_a_source_outage() -> None:
    source, _, _ = _source({"BAD.DE": SourceUnavailable("down")}, "xetra")
    with pytest.raises(SourceUnavailable) as caught:
        asyncio.run(source.bars(["BAD.DE"], "15m", XETRA_OPEN, WINDOW_END, "sip"))
    assert not isinstance(caught.value, PartialBarsError)


@dataclass
class _MemoryRepo:
    session: SessionWindow
    stored: list[DelayedBarRow] = field(default_factory=list)

    def session_for(self, market: str, moment: datetime) -> SessionWindow | None:
        del market
        return self.session if self.session.opens_at <= moment < self.session.closes_at else None

    def last_bar_times(self, symbols: Sequence[str]) -> dict[str, datetime]:
        latest: dict[str, datetime] = {}
        for bar in self.stored:
            if bar.symbol in symbols and bar.ts > latest.get(bar.symbol, bar.ts - timedelta(1)):
                latest[bar.symbol] = bar.ts
        return latest

    def upsert_bars(self, bars: Sequence[DelayedBarRow]) -> list[DelayedBarRow]:
        known = {(bar.symbol, bar.ts) for bar in self.stored}
        new = [bar for bar in bars if (bar.symbol, bar.ts) not in known]
        self.stored.extend(new)
        return new

    def session_summaries(
        self, symbols: Sequence[str], opens_at: datetime, closes_at: datetime
    ) -> dict[str, SessionBarSummary]:
        del symbols, opens_at, closes_at
        return {}


@dataclass
class _MemoryFreshness:
    successes: list[tuple[str, datetime]] = field(default_factory=list)
    failures: list[str] = field(default_factory=list)

    def mark_success(
        self, sym: str, cls: FreshnessClass, as_of: datetime, *, at: datetime | None = None
    ) -> None:
        del cls, at
        self.successes.append((sym, as_of))

    def record_poll_ok(self, sym: str, at: datetime) -> None:
        del sym, at

    def mark_failure(self, sym: str) -> int:
        self.failures.append(sym)
        return len(self.failures)

    def market_status(self, market: str, now: datetime) -> MarketStatus:
        del market, now
        return "open"


class _NullBus:
    def publish_updates(
        self, new_bars: Sequence[DelayedBarRow], summaries: dict[str, SessionBarSummary]
    ) -> None:
        del new_bars, summaries


def _poll(
    source: YahooDelayedSource,
    repo: _MemoryRepo,
    freshness: _MemoryFreshness,
    now: datetime,
    symbols: list[str],
) -> None:
    asyncio.run(
        poll_delayed(
            now,
            client=source,
            repo=repo,
            freshness=freshness,
            bus=_NullBus(),
            symbols=symbols,
            market="xetra",
            feed="sip",
            timeframe="15m",
        )
    )


def test_rfe8_poll_keeps_the_15_minute_delay_and_resumes_from_the_last_bar() -> None:
    source, fake, _ = _source({"SAP.DE": _payload("chart_15m_sap_de.json")}, "xetra")
    repo = _MemoryRepo(SessionWindow(XETRA_OPEN, XETRA_CLOSE))
    freshness = _MemoryFreshness()

    # 09:20 UTC: cutoff 09:05, so the 08:45 bar (ends 09:00) is in and nothing later.
    _poll(source, repo, freshness, datetime(2031, 3, 3, 9, 20, tzinfo=UTC), ["SAP.DE"])
    assert [bar.ts.hour * 60 + bar.ts.minute for bar in repo.stored] == [480, 495, 510, 525]

    # 08:50 UTC poll on a fresh repo: cutoff 08:35, only the 08:00 and 08:15 bars.
    early = _MemoryRepo(SessionWindow(XETRA_OPEN, XETRA_CLOSE))
    _poll(source, early, _MemoryFreshness(), datetime(2031, 3, 3, 8, 50, tzinfo=UTC), ["SAP.DE"])
    assert [bar.ts.minute for bar in early.stored] == [0, 15]

    # A second poll asks again only from the last stored bar and writes nothing new.
    _poll(source, repo, freshness, datetime(2031, 3, 3, 9, 35, tzinfo=UTC), ["SAP.DE"])
    assert len(repo.stored) == 4
    assert fake.requested[-1][0] == "SAP.DE"


def test_poll_stores_good_symbols_and_marks_only_the_failed_one() -> None:
    source, _, _ = _source(
        {"SAP.DE": _payload("chart_15m_sap_de.json"), "BAD.DE": SourceSymbolError("not found")},
        "xetra",
    )
    repo = _MemoryRepo(SessionWindow(XETRA_OPEN, XETRA_CLOSE))
    freshness = _MemoryFreshness()
    _poll(source, repo, freshness, datetime(2031, 3, 3, 9, 20, tzinfo=UTC), ["SAP.DE", "BAD.DE"])
    assert {bar.symbol for bar in repo.stored} == {"SAP.DE"}
    assert freshness.failures == ["BAD.DE"]
    assert {sym for sym, _ in freshness.successes} == {"SAP.DE"}

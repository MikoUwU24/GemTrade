"""Unit tests for AlertEngine (fake store + fake clock)."""

from __future__ import annotations

import datetime
from collections.abc import Sequence
from dataclasses import replace

from gemtrade_data.alerts.engine import AlertEngine
from gemtrade_data.alerts.model import BarInput
from gemtrade_data.alerts.store import AlertRow, Firing, FiringOutcome
from gemtrade_data.contracts._generated import Condition
from gemtrade_data.marketdata.clock import VIETNAM_TZ

MINUTE_MS = 60_000
# 2030-06-10 09:30:00 VN (02:30:00 UTC)
T0 = int(datetime.datetime(2030, 6, 10, 2, 30, tzinfo=datetime.UTC).timestamp() * 1000)
EXPIRES_AT = datetime.datetime(2030, 12, 31, 17, 0, tzinfo=datetime.UTC)


class FakeClock:
    def __init__(self, ts_ms: int) -> None:
        self.ts_ms = ts_ms

    def now(self) -> datetime.datetime:
        return datetime.datetime.fromtimestamp(self.ts_ms / 1000, tz=datetime.UTC)

    def trading_date(self) -> datetime.date:
        return self.now().astimezone(VIETNAM_TZ).date()


class FakeAlertStore:
    def __init__(
        self,
        alerts: Sequence[AlertRow] = (),
        bars_by_symbol: dict[str, list[BarInput]] | None = None,
    ) -> None:
        self.alerts: dict[str, AlertRow] = {row.id: row for row in alerts}
        self.bars_by_symbol: dict[str, list[BarInput]] = {
            sym: list(bars) for sym, bars in (bars_by_symbol or {}).items()
        }
        self.recorded: list[tuple[Firing, datetime.datetime, bool]] = []
        self.load_bars_calls: list[list[str]] = []

    def load_active(self, timeframe: str) -> list[AlertRow]:
        return [
            row
            for row in self.alerts.values()
            if row.status == "active" and row.timeframe == timeframe
        ]

    def load_one(self, alert_id: str) -> AlertRow | None:
        return self.alerts.get(alert_id)

    def load_recent_bars_1m(
        self, symbols: Sequence[str], limit: int = 600
    ) -> dict[str, list[BarInput]]:
        self.load_bars_calls.append(list(symbols))
        return {sym: list(self.bars_by_symbol.get(sym, []))[-limit:] for sym in symbols}

    def record_firing(
        self, firing: Firing, *, now: datetime.datetime, fires_once: bool
    ) -> FiringOutcome:
        row = self.alerts.get(firing.alert_id)
        if row is None or row.status != "active":
            return FiringOutcome("inactive")
        self.recorded.append((firing, now, fires_once))
        return FiringOutcome("recorded", f"notif-{len(self.recorded)}")


def _cond(raw: dict[str, object]) -> Condition:
    return Condition.model_validate(raw)


def _price_alert(
    alert_id: str,
    symbol: str,
    op: str,
    threshold: float,
    *,
    mode: str = "once",
    cooldown_sec: int = 300,
    status: str = "active",
    user_id: str = "user-1",
) -> AlertRow:
    return AlertRow(
        id=alert_id,
        user_id=user_id,
        symbol=symbol,
        timeframe="1m",
        condition=_cond(
            {
                "all": [
                    {
                        "left": {"kind": "price"},
                        "op": op,
                        "right": {"kind": "const", "value": threshold},
                    }
                ]
            }
        ),
        mode=mode,
        cooldown_sec=cooldown_sec,
        tick_price=True,
        status=status,
        note=None,
        expires_at=EXPIRES_AT,
        last_fired_at=None,
        last_fired_bar_ts=None,
    )


def _sma_alert(
    alert_id: str,
    symbol: str,
    period: int,
    *,
    op: str = ">",
    mode: str = "every_bar",
    cooldown_sec: int = 300,
    status: str = "active",
) -> AlertRow:
    return AlertRow(
        id=alert_id,
        user_id="user-1",
        symbol=symbol,
        timeframe="1m",
        condition=_cond(
            {
                "all": [
                    {
                        "left": {"kind": "price"},
                        "op": op,
                        "right": {"kind": "indicator", "params": {"id": "sma", "n": period}},
                    }
                ]
            }
        ),
        mode=mode,
        cooldown_sec=cooldown_sec,
        tick_price=False,
        status=status,
        note=None,
        expires_at=EXPIRES_AT,
        last_fired_at=None,
        last_fired_bar_ts=None,
    )


def _bar(start_ms: int, close: int, *, volume: int = 100, reference: int | None = None) -> BarInput:
    return BarInput(
        start_ms=start_ms,
        open=close,
        high=close,
        low=close,
        close=close,
        volume=volume,
        reference=reference,
    )


def test_price_alert_fires_on_the_crossing_tick_not_at_bar_close() -> None:
    """AT-S7-07: tick-price alert fires immediately on the crossing tick, not at bar close."""
    alert = _price_alert("a-1", "FPT", ">=", 125_000, mode="once")
    store = FakeAlertStore([alert])
    clock = FakeClock(T0 + 5_000)
    engine = AlertEngine(store, clock)
    engine.load()

    # Tick below threshold -> no firing
    assert engine.on_tick("FPT", 124_500, T0 + 5_000) == []

    # Crossing tick mid-minute -> fires immediately with minute floor bar_ts_ms
    clock.ts_ms = T0 + 12_000
    firings = engine.on_tick("FPT", 125_000, T0 + 12_000)
    assert len(firings) == 1
    assert firings[0].alert_id == "a-1"
    assert firings[0].user_id == "user-1"
    assert firings[0].symbol == "FPT"
    assert firings[0].bar_ts_ms == T0
    assert firings[0].fires_once is True

    # Commit firing marks the once-alert as fired and removes it from index
    notif_id = engine.commit_firing(firings[0])
    assert notif_id == "notif-1"

    # Closing the bar afterwards does NOT fire the tick-price alert again
    clock.ts_ms = T0 + MINUTE_MS
    assert engine.on_bar_closed("FPT", _bar(T0, 125_500)) == []


def test_price_alert_respects_price_scale_1() -> None:
    """Review Focus 5: VN30F futures (priceScale=1) const 13000 matches ticks 12990 -> 13000."""
    alert = _price_alert("a-fut", "41I1GC000", ">=", 13_000, mode="once")
    store = FakeAlertStore([alert])
    clock = FakeClock(T0 + 1_000)
    engine = AlertEngine(store, clock)
    engine.load()

    assert engine.on_tick("41I1GC000", 12_990, T0 + 1_000) == []
    clock.ts_ms = T0 + 2_000
    firings = engine.on_tick("41I1GC000", 13_000, T0 + 2_000)
    assert len(firings) == 1
    assert firings[0].alert_id == "a-fut"
    assert firings[0].symbol == "41I1GC000"
    assert firings[0].payload["price"] == 13_000


def test_revised_closed_bar_does_not_advance_indicators_or_refire() -> None:
    """Review Focus 1: a revised closed bar (start_ms <= last_closed_ms) is ignored."""
    # SMA(3): warm up with 2 bars [100, 100]; 3rd bar at T0 + 2m (close=120) -> SMA=106.67, fires.
    # A revised bar at T0 + 2m must NOT advance SMA again or refire.
    alert = _sma_alert("a-sma", "FPT", period=3, op=">", mode="every_bar", cooldown_sec=300)
    warmup = [_bar(T0, 100), _bar(T0 + MINUTE_MS, 100)]
    store = FakeAlertStore([alert], bars_by_symbol={"FPT": warmup})
    clock = FakeClock(T0 + 3 * MINUTE_MS)
    engine = AlertEngine(store, clock)
    engine.load()

    bar_ts = T0 + 2 * MINUTE_MS
    first = engine.on_bar_closed("FPT", _bar(bar_ts, 120))
    assert len(first) == 1
    assert first[0].alert_id == "a-sma"
    assert first[0].bar_ts_ms == bar_ts

    # Revised closed bar for the same minute (even without commit_firing) must be ignored.
    revised = engine.on_bar_closed("FPT", _bar(bar_ts, 130))
    assert revised == []

    # Next bar at T0 + 3m with close=100:
    # If revision was ignored, SMA(3) = (100 + 120 + 100) / 3 = 106.67 -> 100 > 106.67 is False.
    # If revision HAD advanced indicators, SMA(3) would be (120 + 130 + 100) / 3 = 116.67,
    # and more importantly a bar at close=110 tests the exact SMA value:
    # Without revision: (100 + 120 + 110)/3 = 110.0 -> 110 > 110.0 is False.
    # Wait: test close=115 -> without revision: (100+120+115)/3=111.67 (115 > 111.67 True);
    # with revision: (120+130+115)/3=121.67 (115 > 121.67 False)!
    clock.ts_ms = T0 + 10 * MINUTE_MS  # past cooldown
    next_bar = engine.on_bar_closed("FPT", _bar(T0 + 3 * MINUTE_MS, 115))
    assert len(next_bar) == 1


def test_paused_alert_never_fires() -> None:
    """Review Focus 3: apply_change after pausing removes the alert from evaluation."""
    alert = _price_alert("a-pause", "FPT", ">=", 125_000, mode="every_bar")
    store = FakeAlertStore([alert])
    clock = FakeClock(T0 + 1_000)
    engine = AlertEngine(store, clock)
    engine.load()

    assert engine.on_tick("FPT", 124_000, T0 + 1_000) == []

    # User pauses the alert in Postgres, then API publishes alerts:changed
    store.alerts["a-pause"] = replace(alert, status="paused")
    engine.apply_change("a-pause", "upsert")

    clock.ts_ms = T0 + 2_000
    assert engine.on_tick("FPT", 126_000, T0 + 2_000) == []


def test_created_alert_is_evaluated_from_the_next_bar() -> None:
    """Review Focus 3: creating an alert via apply_change loads warm-up bars for the new symbol."""
    warmup = [_bar(T0, 50_000), _bar(T0 + MINUTE_MS, 50_000)]
    store = FakeAlertStore([], bars_by_symbol={"VNM": warmup})
    clock = FakeClock(T0 + 2 * MINUTE_MS)
    engine = AlertEngine(store, clock)
    engine.load()

    # Initially no alerts -> VNM not warmed up
    assert store.load_bars_calls == []

    # User creates SMA(3) alert on VNM
    new_alert = _sma_alert("a-new", "VNM", period=3, op=">", mode="once")
    store.alerts["a-new"] = new_alert
    engine.apply_change("a-new", "upsert")

    assert store.load_bars_calls == [["VNM"]]

    # Very next closed bar finishes the 3-bar SMA warm-up and fires immediately
    clock.ts_ms = T0 + 3 * MINUTE_MS
    firings = engine.on_bar_closed("VNM", _bar(T0 + 2 * MINUTE_MS, 55_000))
    assert len(firings) == 1
    assert firings[0].alert_id == "a-new"
    assert firings[0].symbol == "VNM"


def test_deleted_alert_is_removed_from_the_price_index() -> None:
    """Deleting an alert via apply_change removes it from the tick-price index."""
    alert = _price_alert("a-del", "FPT", "<=", 120_000, mode="once")
    store = FakeAlertStore([alert])
    clock = FakeClock(T0 + 1_000)
    engine = AlertEngine(store, clock)
    engine.load()

    assert engine.on_tick("FPT", 121_000, T0 + 1_000) == []

    del store.alerts["a-del"]
    engine.apply_change("a-del", "delete")

    clock.ts_ms = T0 + 2_000
    assert engine.on_tick("FPT", 119_000, T0 + 2_000) == []


def test_commit_firing_rechecks_state_across_minute_boundary_in_same_batch() -> None:
    """Two firings for the same alert queued in one batch across a minute boundary commit once."""
    once_alert = _price_alert("a-once", "FPT", ">=", 125_000, mode="once")
    cool_alert = _price_alert("a-cool", "VNM", ">=", 60_000, mode="every_bar", cooldown_sec=300)
    store = FakeAlertStore([once_alert, cool_alert])
    clock = FakeClock(T0 + 59_000)
    engine = AlertEngine(store, clock)
    engine.load()

    # Batch spans minute 0 -> minute 1: both alerts cross in minute 0, dip, and cross again in min 1
    firings: list[Firing] = []
    firings.extend(engine.on_tick("FPT", 124_000, T0 + 58_000))
    firings.extend(engine.on_tick("FPT", 125_000, T0 + 59_000))
    firings.extend(engine.on_tick("VNM", 59_000, T0 + 58_000))
    firings.extend(engine.on_tick("VNM", 60_000, T0 + 59_000))

    clock.ts_ms = T0 + MINUTE_MS + 1_000
    firings.extend(engine.on_tick("FPT", 124_000, T0 + MINUTE_MS))
    firings.extend(engine.on_tick("FPT", 125_500, T0 + MINUTE_MS + 1_000))
    firings.extend(engine.on_tick("VNM", 59_000, T0 + MINUTE_MS))
    firings.extend(engine.on_tick("VNM", 60_500, T0 + MINUTE_MS + 1_000))

    # Before commit, both minute 0 and minute 1 firings were enqueued for each alert
    assert [f.alert_id for f in firings] == ["a-once", "a-cool", "a-once", "a-cool"]

    # Committing the batch must only persist the first firing of each alert
    committed = [engine.commit_firing(f) for f in firings]
    assert committed == ["notif-1", "notif-2", None, None]
    assert [rec[0].alert_id for rec in store.recorded] == ["a-once", "a-cool"]


def _engine_with(
    alerts: Sequence[AlertRow], ts_ms: int, **bars: list[BarInput]
) -> tuple[AlertEngine, FakeAlertStore, FakeClock]:
    store = FakeAlertStore(alerts, bars_by_symbol=bars or None)
    clock = FakeClock(ts_ms)
    engine = AlertEngine(store, clock)
    engine.load()
    return engine, store, clock


def test_new_tick_alert_already_true_fires_on_next_tick_beside_another_alert() -> None:
    """BR-61 is a level: `price >= X` holds on the next tick even without a crossing."""
    other = _price_alert("a-other", "FPT", ">=", 130_000, mode="once")
    engine, store, clock = _engine_with([other], T0 + 1_000)
    assert engine.on_tick("FPT", 125_000, T0 + 1_000) == []

    store.alerts["a-new"] = _price_alert("a-new", "FPT", ">=", 124_500, mode="once")
    engine.apply_change("a-new", "upsert")

    clock.ts_ms = T0 + 2_000
    firings = engine.on_tick("FPT", 125_100, T0 + 2_000)
    assert [f.alert_id for f in firings] == ["a-new"]


def test_once_per_day_tick_alert_fires_again_next_day_while_price_stays_past() -> None:
    alert = _price_alert("a-day", "FPT", ">=", 44_500, mode="once_per_day")
    engine, _store, clock = _engine_with([alert], T0 + 1_000)

    first = engine.on_tick("FPT", 45_000, T0 + 1_000)
    assert len(first) == 1
    engine.commit_firing(first[0])
    clock.ts_ms = T0 + 2 * MINUTE_MS
    assert engine.on_tick("FPT", 45_200, T0 + 2 * MINUTE_MS) == []

    next_day = T0 + 24 * 60 * MINUTE_MS
    clock.ts_ms = next_day
    again = engine.on_tick("FPT", 45_200, next_day)
    assert [f.alert_id for f in again] == ["a-day"]


def test_every_bar_tick_alert_fires_after_cooldown_without_a_new_crossing() -> None:
    alert = _price_alert("a-bar", "FPT", "<=", 120_000, mode="every_bar", cooldown_sec=300)
    engine, _store, clock = _engine_with([alert], T0 + 1_000)

    first = engine.on_tick("FPT", 119_000, T0 + 1_000)
    engine.commit_firing(first[0])
    clock.ts_ms = T0 + 3 * MINUTE_MS
    assert engine.on_tick("FPT", 118_500, T0 + 3 * MINUTE_MS) == []

    clock.ts_ms = T0 + 6 * MINUTE_MS
    assert len(engine.on_tick("FPT", 118_500, T0 + 6 * MINUTE_MS)) == 1


def test_commit_of_an_alert_paused_in_postgres_records_nothing_and_evicts_it() -> None:
    alert = _price_alert("a-p", "FPT", ">=", 125_000, mode="every_bar")
    engine, store, clock = _engine_with([alert], T0 + 1_000)
    firings = engine.on_tick("FPT", 125_000, T0 + 1_000)

    store.alerts["a-p"] = replace(alert, status="paused")  # alerts:changed not yet seen
    assert engine.commit_firing(firings[0]) is None
    assert store.recorded == []

    clock.ts_ms = T0 + 10 * MINUTE_MS
    assert engine.on_tick("FPT", 126_000, T0 + 10 * MINUTE_MS) == []


def test_resync_picks_up_changes_whose_message_was_missed() -> None:
    paused_later = _price_alert("a-gone", "FPT", ">=", 125_000, mode="every_bar")
    engine, store, clock = _engine_with([paused_later], T0 + 1_000)

    del store.alerts["a-gone"]
    store.alerts["a-added"] = _price_alert("a-added", "VNM", "<=", 60_000, mode="once")
    engine.resync()

    clock.ts_ms = T0 + 2_000
    assert engine.on_tick("FPT", 126_000, T0 + 2_000) == []
    assert [f.alert_id for f in engine.on_tick("VNM", 59_000, T0 + 2_000)] == ["a-added"]


def test_resync_refreshes_a_changed_bar_alert_without_rewarming_its_symbol() -> None:
    alert = _sma_alert("a-sma", "FPT", period=3, op=">", mode="every_bar")
    warmup = [_bar(T0, 100), _bar(T0 + MINUTE_MS, 100)]
    engine, store, _clock = _engine_with([alert], T0 + 3 * MINUTE_MS, FPT=warmup)

    store.alerts["a-sma"] = replace(alert, note="edited", updated_at=EXPIRES_AT)
    engine.resync()

    assert store.load_bars_calls == [["FPT"]]
    firings = engine.on_bar_closed("FPT", _bar(T0 + 2 * MINUTE_MS, 120))
    assert [f.payload.get("note") for f in firings] == ["edited"]


def test_failed_reload_in_apply_change_keeps_the_alert_until_resync() -> None:
    alert = _price_alert("a-keep", "FPT", ">=", 125_000, mode="every_bar")
    engine, store, clock = _engine_with([alert], T0 + 1_000)

    def broken_load_one(alert_id: str) -> AlertRow | None:
        raise RuntimeError(f"db down while loading {alert_id}")

    store.load_one = broken_load_one  # type: ignore[method-assign]
    try:
        engine.apply_change("a-keep", "upsert")
    except RuntimeError:
        pass
    else:
        raise AssertionError("apply_change should propagate the store error")

    clock.ts_ms = T0 + 2_000
    assert [f.alert_id for f in engine.on_tick("FPT", 125_500, T0 + 2_000)] == ["a-keep"]


def test_reset_symbol_after_a_replay_rewind_evaluates_earlier_bars_again() -> None:
    alert = _sma_alert("a-sma", "FPT", period=2, op=">", mode="every_bar", cooldown_sec=300)
    late = T0 + 300 * MINUTE_MS
    engine, _store, clock = _engine_with([alert], late, FPT=[_bar(late, 100)])

    engine.reset_symbol("FPT")
    clock.ts_ms = T0 + MINUTE_MS
    engine.on_bar_closed("FPT", _bar(T0, 100))
    firings = engine.on_bar_closed("FPT", _bar(T0 + MINUTE_MS, 120))
    assert [f.alert_id for f in firings] == ["a-sma"]

import pytest
from pydantic import ValidationError

from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, Tick

SPEC_TICK = {
    "v": 1,
    "src": "dnse",
    "sym": "FPT",
    "ts": 1763620215123,
    "px": 125300,
    "vol": 1500,
    "side": "B",
    "seq": 88123,
}
BTC_PRICE_SCALED = 100_000 * 10**8


def test_tick_accepts_architecture_example() -> None:
    assert Tick.model_validate(SPEC_TICK).px == 125300


def test_tick_seq_is_optional() -> None:
    tick = Tick.model_validate({k: v for k, v in SPEC_TICK.items() if k != "seq"})
    assert tick.seq is None


def test_tick_rejects_float_price() -> None:
    with pytest.raises(ValidationError):
        Tick.model_validate({**SPEC_TICK, "px": 125300.5})


def test_tick_rejects_unknown_side() -> None:
    with pytest.raises(ValidationError):
        Tick.model_validate({**SPEC_TICK, "side": "X"})


def test_tick_holds_scaled_btc_price() -> None:
    tick = Tick.model_validate({**SPEC_TICK, "sym": "BINANCE:BTCUSDT", "px": BTC_PRICE_SCALED})
    assert tick.px == BTC_PRICE_SCALED


def test_session_event_rejects_unknown_phase() -> None:
    event = {"v": 1, "kind": "session", "market": "HOSE", "phase": "LUNCH", "ts": 1}
    with pytest.raises(ValidationError):
        SessionEvent.model_validate(event)


def test_session_and_clock_events_parse() -> None:
    session = SessionEvent.model_validate(
        {"v": 1, "kind": "session", "market": "HOSE", "phase": "ATC", "ts": 1}
    )
    assert session.phase.value == "ATC"
    assert ClockEvent.model_validate({"v": 1, "kind": "clock", "ts": 1}).ts == 1

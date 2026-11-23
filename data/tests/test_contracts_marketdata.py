import pytest
from pydantic import ValidationError

from gemtrade_data.contracts._generated import (
    BarEvent,
    ClockEvent,
    Quote,
    SessionEvent,
    SourceSwitchEvent,
    Tick,
)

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


def test_tick_rejects_integral_float_price() -> None:
    with pytest.raises(ValidationError):
        Tick.model_validate({**SPEC_TICK, "px": 125300.0})


def test_tick_rejects_numeric_string_price() -> None:
    with pytest.raises(ValidationError):
        Tick.model_validate({**SPEC_TICK, "px": "125300"})


SPEC_QUOTE = {
    "v": 1,
    "sym": "FPT",
    "ts": 1763620215123,
    "px": 125300,
    "ref": 124100,
    "ceil": 132787,
    "floor": 115413,
    "open": 124100,
    "high": 125300,
    "low": 124100,
    "chg": 1200,
    "chgPct": 0.97,
    "vol": 1234500,
    "bid": [[125300, 500], [125200, 400], [125100, 300]],
    "ask": [[125400, 500]],
    "session": "CONT",
}


def test_quote_round_trips_json() -> None:
    quote = Quote.model_validate_json(Quote.model_validate(SPEC_QUOTE).model_dump_json())
    assert quote.model_dump(mode="json") == SPEC_QUOTE


def test_quote_rejects_fourth_book_level() -> None:
    with pytest.raises(ValidationError):
        Quote.model_validate({**SPEC_QUOTE, "bid": [[1, 1]] * 4})


def test_bar_event_parses_nested_bar() -> None:
    event = BarEvent.model_validate(
        {"v": 1, "sym": "FPT", "b": [60000, 1, 2, 0, 1, 10], "closed": True}
    )
    assert event.closed is True


def test_source_switch_event_uses_from_and_to() -> None:
    event = SourceSwitchEvent.model_validate(
        {"v": 1, "kind": "source_switch", "from": "dnse", "to": "ssi", "ts": 1}
    )
    assert (event.from_, event.to) == ("dnse", "ssi")

import json
from pathlib import Path
from typing import Any

import pytest

from gemtrade_data.contracts._generated import Phase, SessionEvent, Side, Tick
from gemtrade_data.realtime.dnse_messages import (
    SESSION_PHASES,
    DnseFeedState,
    dnse_message_to_events,
)
from gemtrade_data.realtime.reference_prices import InstrumentMeta

FIXTURES = Path(__file__).parent / "fixtures" / "dnse_stream"
STREAM: dict[str, Any] = json.loads((FIXTURES / "stream_messages.json").read_text(encoding="utf-8"))
REST_TRADES: list[dict[str, Any]] = json.loads(
    (FIXTURES / "rest_trades.json").read_text(encoding="utf-8")
)
CONTROL: list[dict[str, Any]] = json.loads(
    (FIXTURES / "control_messages.json").read_text(encoding="utf-8")
)

INSTRUMENTS = {
    "FPT": InstrumentMeta("FPT", "stock", "HOSE", 0),
    "SHS": InstrumentMeta("SHS", "stock", "HNX", 0),
    "ACV": InstrumentMeta("ACV", "stock", "UPCOM", 0),
    "CVPB2630": InstrumentMeta("CVPB2630", "cw", "HOSE", 0),
    "41I1GC000": InstrumentMeta("41I1GC000", "future", "HNX", 1),
    "VN30": InstrumentMeta("VN30", "index", "INDEX", 2),
    "HNXINDEX": InstrumentMeta("HNXINDEX", "index", "INDEX", 2),
}
FPT_ATO_MS = 1_795_400_101_500  # 2026-11-23 09:15:01.500 ICT


def _only_tick(raw: object) -> Tick:
    events = dnse_message_to_events(raw, INSTRUMENTS)
    assert len(events) == 1
    tick = events[0]
    assert isinstance(tick, Tick)
    return tick


def test_trade_extra_stock_scales_price_and_volume_and_uses_cumulative_volume_as_seq() -> None:
    tick = _only_tick(STREAM["trade_extra_fpt"])
    assert tick == Tick(
        v=1, src="dnse", sym="FPT", ts=FPT_ATO_MS, px=44_900, vol=200, side=Side.S, seq=20
    )


def test_trade_extra_cw_is_thousand_vnd_scale_0_volume_unit_10() -> None:
    tick = _only_tick(STREAM["trade_extra_cw"])
    expected = ("CVPB2630", 290, 5_000, Side.B, 500)
    assert (tick.sym, tick.px, tick.vol, tick.side, tick.seq) == expected


def test_trade_extra_future_is_points_scale_1_volume_in_contracts() -> None:
    tick = _only_tick(STREAM["trade_extra_future"])
    expected = ("41I1GC000", 17_751, 1, Side.B, 1551)
    assert (tick.sym, tick.px, tick.vol, tick.side, tick.seq) == expected


def test_numeric_side_is_mapped_like_the_sdk_enum() -> None:
    assert _only_tick(STREAM["trade_extra_int_side"]).side is Side.S


def test_plain_trade_channel_has_no_side() -> None:
    tick = _only_tick(STREAM["trade_plain"])
    assert (tick.side, tick.px, tick.seq) == (Side.U, 44_900, 20)


def test_market_index_becomes_an_index_tick_with_cumulative_volume_in_seq() -> None:
    tick = _only_tick(STREAM["market_index_vn30"])
    assert tick.sym == "VN30"
    assert tick.px == 179_365
    assert tick.ts == 1_795_418_995_046
    assert (tick.vol, tick.side) == (0, Side.U)
    assert tick.seq == STREAM["market_index_vn30"]["totalVolumeTraded"]


def test_market_index_name_maps_to_our_index_symbol() -> None:
    raw = {**STREAM["market_index_vn30"], "indexName": "HNX", "valueIndexes": 232.23}
    tick = _only_tick(raw)
    assert (tick.sym, tick.px) == ("HNXINDEX", 23_223)


@pytest.mark.parametrize(
    ("key", "market", "phase"),
    [
        ("session_sto_continuous", "HOSE", Phase.CONT),
        ("session_stx_lunch", "HNX", Phase.BREAK),
        ("session_fio_atc", "DERIVATIVES", Phase.ATC),
        ("session_upx_board_end", "UPCOM", Phase.CLOSED),
    ],
)
def test_session_messages_map_group_and_event_to_market_and_phase(
    key: str, market: str, phase: Phase
) -> None:
    events = dnse_message_to_events(STREAM[key], INSTRUMENTS)
    assert len(events) == 1
    event = events[0]
    assert isinstance(event, SessionEvent)
    assert (event.market, event.phase) == (market, phase)
    raw_time = STREAM[key]["sendingTime"]
    assert event.ts == raw_time["Seconds"] * 1000 + raw_time["Nanos"] // 1_000_000


def test_session_without_time_falls_back_to_receive_time() -> None:
    raw = {k: v for k, v in STREAM["session_sto_continuous"].items() if k != "sendingTime"}
    events = dnse_message_to_events(raw, INSTRUMENTS, received_ms=42)
    assert [e.ts for e in events] == [42]


def test_session_phase_table_covers_the_documented_events() -> None:
    assert SESSION_PHASES["AA1"] is Phase.ATO
    assert SESSION_PHASES["AW9"] is Phase.CONT
    assert SESSION_PHASES["AC2"] is Phase.CLOSED


def _row_id(row: dict[str, Any]) -> str:
    return f"{row['symbol']}-{row['totalVolumeTraded']}"


@pytest.mark.parametrize("row", REST_TRADES, ids=_row_id)
def test_every_rest_trade_row_maps_to_one_tick(row: dict[str, Any]) -> None:
    tick = _only_tick({"T": "te", **row})
    assert tick.seq == row["totalVolumeTraded"]
    assert tick.ts > 0


def test_rest_time_string_is_read_as_vietnam_time() -> None:
    assert _only_tick({"T": "te", **REST_TRADES[0]}).ts == FPT_ATO_MS


def test_unspecified_side_is_u() -> None:
    unspecified = next(row for row in REST_TRADES if row["side"] == "UNSPECIFIED")
    assert _only_tick({"T": "te", **unspecified}).side is Side.U


@pytest.mark.parametrize(
    "raw",
    [
        None,
        "garbage",
        [1, 2],
        {},
        {"T": "te"},
        {**STREAM["trade_extra_fpt"], "symbol": "NOTASYMBOL"},
        {**STREAM["trade_extra_fpt"], "matchPrice": "abc"},
        {**STREAM["trade_extra_fpt"], "matchQtty": -5},
        {**STREAM["trade_extra_fpt"], "matchQtty": 1.5},
        {**STREAM["trade_extra_fpt"], "time": "not a time"},
        {**STREAM["trade_extra_fpt"], "time": None},
        {**STREAM["session_sto_continuous"], "eventId": "ZZ9"},
        {**STREAM["session_sto_continuous"], "tscProdGrpId": "HCX"},
        {**STREAM["market_index_vn30"], "indexName": "VN100"},
        STREAM["security_definition_fpt"],
        {"T": "zz", "symbol": "FPT"},
        *CONTROL,
    ],
)
def test_unmappable_messages_are_skipped_without_raising(raw: object) -> None:
    assert dnse_message_to_events(raw, INSTRUMENTS) == []


def test_feed_state_counts_skips_by_reason() -> None:
    feed = DnseFeedState(INSTRUMENTS)
    feed.accept_message("garbage", received_ms=0)
    feed.accept_message({**STREAM["trade_extra_fpt"], "symbol": "ZZZ"}, received_ms=0)
    feed.accept_message(STREAM["security_definition_fpt"], received_ms=0)
    assert feed.skipped == {"not_an_object": 1, "unknown_symbol": 1, "unhandled_type:sd": 1}


def test_feed_state_drops_a_trade_already_seen_by_seq() -> None:
    feed = DnseFeedState(INSTRUMENTS)
    first = feed.accept_message(STREAM["trade_extra_fpt"], received_ms=0)
    again = feed.accept_message(STREAM["trade_extra_fpt"], received_ms=0)
    assert len(first) == 1
    assert again == []
    assert feed.duplicates == 1


def test_feed_state_keeps_genuine_identical_trades_with_different_seq() -> None:
    feed = DnseFeedState(INSTRUMENTS)
    base = STREAM["trade_extra_fpt"]
    feed.accept_message(base, received_ms=0)
    twin = {**base, "totalVolumeTraded": base["totalVolumeTraded"] + base["matchQtty"]}
    assert len(feed.accept_message(twin, received_ms=0)) == 1


def test_feed_state_turns_index_cumulative_volume_into_deltas() -> None:
    feed = DnseFeedState(INSTRUMENTS)
    first = STREAM["market_index_vn30"]
    later = {**first, "totalVolumeTraded": first["totalVolumeTraded"] + 1_000}
    assert [t.vol for t in feed.accept_message(first, received_ms=0) if isinstance(t, Tick)] == [0]
    assert [t.vol for t in feed.accept_message(later, received_ms=0) if isinstance(t, Tick)] == [
        1_000
    ]
    # Snapshots repeat during lunch with the same total: not duplicates, just no new volume.
    assert [t.vol for t in feed.accept_message(later, received_ms=0) if isinstance(t, Tick)] == [0]


def test_trade_rows_are_sorted_by_time_then_seq_and_deduped() -> None:
    tied = [row for row in REST_TRADES if row["time"] == "2026-11-23 13:46:53.935"]
    shuffled = [tied[2], tied[0], tied[3], tied[1], tied[0]]
    feed = DnseFeedState(INSTRUMENTS, src="rest_poll")
    ticks = feed.accept_trade_rows(shuffled)
    assert [t.seq for t in ticks] == sorted(row["totalVolumeTraded"] for row in tied)
    assert {t.src for t in ticks} == {"rest_poll"}
    assert feed.last_trade_ms("FPT") == ticks[-1].ts


def test_seq_memory_resets_on_a_new_trading_day() -> None:
    feed = DnseFeedState(INSTRUMENTS)
    today = STREAM["trade_extra_fpt"]
    tomorrow_time = {"Seconds": today["time"]["Seconds"] + 86_400, "Nanos": 0}
    feed.accept_message(today, received_ms=0)
    assert len(feed.accept_message({**today, "time": tomorrow_time}, received_ms=0)) == 1

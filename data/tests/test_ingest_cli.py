from collections.abc import Sequence

import pytest

from gemtrade_data.cli import (
    VnMarket,
    _ingest_specs,
    _parse_args,
    _source_market,
    build_ingest_sources,
)
from gemtrade_data.realtime.dnse_stream import DnseStreamSource
from gemtrade_data.realtime.reference_prices import InstrumentMeta
from gemtrade_data.realtime.session_hours import resolve_session_mode

INSTRUMENTS = {
    "FPT": InstrumentMeta("FPT", "stock", "HOSE", 0),
    "41I1GC000": InstrumentMeta("41I1GC000", "future", "HNX", 1),
    "VNINDEX": InstrumentMeta("VNINDEX", "index", "INDEX", 2),
}


@pytest.fixture(autouse=True)
def _dnse_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgres://unused")
    monkeypatch.setenv("DNSE_API_KEY", "test-key")
    monkeypatch.setenv("DNSE_API_SECRET", "test-secret")


def _load_market(requested: Sequence[str]) -> VnMarket:
    aliases = {"VN30F1M": "41I1GC000"}
    return VnMarket([aliases.get(symbol, symbol) for symbol in requested], INSTRUMENTS)


def test_dnse_primary_with_rest_poll_standby_resolves_the_futures_alias() -> None:
    args = _parse_args(
        [
            "ingest",
            "--primary",
            "dnse",
            "--standby",
            "rest_poll",
            "--symbols",
            "fpt,vn30f1m,vnindex",
        ]
    )
    sources = build_ingest_sources(args, _ingest_specs(args), _load_market)
    assert [source.name for source in sources] == ["dnse", "rest_poll"]
    stream = sources[0]
    assert isinstance(stream, DnseStreamSource)
    assert [symbol for shard in stream.shards for symbol in shard.trade_symbols] == [
        "FPT",
        "41I1GC000",
    ]


def test_dnse_needs_symbols() -> None:
    args = _parse_args(["ingest", "--primary", "dnse"])
    with pytest.raises(ValueError, match="--symbols"):
        build_ingest_sources(args, _ingest_specs(args), _load_market)


def test_auto_session_for_vn_sources_is_the_hose_policy() -> None:
    markets = [_source_market("dnse", None), _source_market("rest_poll", None)]
    assert resolve_session_mode("auto", markets) == "hose"

from collections.abc import Sequence
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from gemtrade_data.cli import (
    VnContext,
    VnMarket,
    _ingest_specs,
    _parse_args,
    _prepare_ingest,
    _source_market,
    build_ingest_sources,
    load_vn_market,
    resolve_aliases,
    resolve_standby_symbols,
)
from gemtrade_data.config import Settings
from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.marketdata.binance import stream_url as binance_stream_url
from gemtrade_data.marketdata.clock import LiveClock
from gemtrade_data.realtime.alias_resolver import AliasResolver
from gemtrade_data.realtime.dnse_stream import DnseStreamSource
from gemtrade_data.realtime.reference_prices import InstrumentMeta
from gemtrade_data.realtime.rest_poll import RestPollSource, poll_interval_s
from gemtrade_data.realtime.session_hours import resolve_session_mode

INSTRUMENTS = {
    "FPT": InstrumentMeta("FPT", "stock", "HOSE", 0),
    "HPG": InstrumentMeta("HPG", "stock", "HOSE", 0),
    "CEO": InstrumentMeta("CEO", "stock", "HNX", 0),
    "41I1GC000": InstrumentMeta("41I1GC000", "future", "HNX", 1),
    "VNINDEX": InstrumentMeta("VNINDEX", "index", "INDEX", 2),
}


@pytest.fixture(autouse=True)
def _dnse_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgres://unused")
    monkeypatch.setenv("DNSE_API_KEY", "test-key")
    monkeypatch.setenv("DNSE_API_SECRET", "test-secret")


def _load_market(
    requested: Sequence[str],
    standby_requested: Sequence[str] | None = None,
) -> VnMarket:
    aliases = {"VN30F1M": "41I1GC000"}
    symbols = list(dict.fromkeys(aliases.get(symbol, symbol) for symbol in requested))
    standby = resolve_standby_symbols(standby_requested, symbols, aliases)
    return VnMarket(symbols, INSTRUMENTS, standby_symbols=standby)


VN = VnContext(load_market=_load_market, session=lambda _now: True)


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
    sources = build_ingest_sources(args, _ingest_specs(args), VN)
    assert [source.name for source in sources] == ["dnse", "rest_poll"]
    stream = sources[0]
    assert isinstance(stream, DnseStreamSource)
    assert [symbol for shard in stream.shards for symbol in shard.trade_symbols] == [
        "FPT",
        "41I1GC000",
    ]


def test_ingest_defaults_to_hose_stock_foreign_and_supports_explicit_disable() -> None:
    command = ["ingest", "--primary", "dnse", "--symbols", "FPT,CEO,VN30F1M,VNINDEX"]
    for extra, expected in [([], ["FPT"]), (["--foreign-exchanges", ""], [])]:
        args = _parse_args(command + extra)
        stream = build_ingest_sources(args, _ingest_specs(args), VN)[0]
        assert isinstance(stream, DnseStreamSource)
        assert [sym for shard in stream.shards for sym in shard.foreign_symbols] == expected


def test_prepares_hnx_and_upcom_poll_even_outside_standby_priority() -> None:
    command = [
        "ingest",
        "--primary",
        "dnse",
        "--standby",
        "rest_poll",
        "--symbols",
        "FPT,CEO,ACV,VN30F1M,VNINDEX",
        "--standby-symbols",
        "FPT",
    ]
    instruments = {**INSTRUMENTS, "ACV": InstrumentMeta("ACV", "stock", "UPCOM", 0)}

    def load(requested: Sequence[str], standby: Sequence[str] | None) -> VnMarket:
        market = _load_market(requested, standby)
        return VnMarket(market.symbols, instruments, market.standby_symbols)

    for extra, expected in [
        ([], {"CEO": "HNX", "ACV": "UPCOM"}),
        (["--foreign-exchanges", ""], {}),
    ]:
        args = _parse_args(command + extra)
        context = VnContext(load, VN.session)
        _, foreign = _prepare_ingest(args, _ingest_specs(args), context, LiveClock())
        assert foreign.poll == expected


def test_foreign_flows_off_with_another_primary_says_so(
    caplog: pytest.LogCaptureFixture, tmp_path: Path
) -> None:
    command = ["ingest", "--primary", "replay", "--replay-file", str(tmp_path / "r.parquet")]
    command += ["--standby", "rest_poll", "--symbols", "FPT,CEO"]
    args = _parse_args(command)
    _, foreign = _prepare_ingest(args, _ingest_specs(args), VN, LiveClock())
    assert (foreign.stream, foreign.poll) == ((), {})
    assert "foreign flows are off" in caplog.text
    caplog.clear()
    args = _parse_args([*command, "--foreign-exchanges", ""])
    _prepare_ingest(args, _ingest_specs(args), VN, LiveClock())
    assert "foreign flows are off" not in caplog.text


def test_dnse_needs_symbols() -> None:
    args = _parse_args(["ingest", "--primary", "dnse"])
    with pytest.raises(ValueError, match="--symbols"):
        build_ingest_sources(args, _ingest_specs(args), VN)


def test_auto_session_for_vn_sources_is_the_hose_policy() -> None:
    markets = [_source_market("dnse", None, None), _source_market("rest_poll", None, None)]
    assert resolve_session_mode("auto", markets) == "hose"


def test_alias_resolution_announces_daily_roll(
    capsys: pytest.CaptureFixture[str],
) -> None:
    resolved = resolve_aliases(["FPT", "VN30F1M"], {"VN30F1M": "41I1GC000"})
    assert resolved == ["FPT", "41I1GC000"]
    err = capsys.readouterr().err
    assert "VN30F1M -> 41I1GC000" in err
    assert "daily" in err


def test_replay_standby_behind_a_live_feed_needs_the_dev_flag(tmp_path: Path) -> None:
    """M2: a replay standby would publish old recordings into a live market on failover."""
    replay = tmp_path / "ticks.parquet"
    base = ["ingest", "--primary", "dnse", "--standby", "replay", "--replay-file", str(replay)]
    with pytest.raises(ValueError, match="--allow-replay-standby"):
        _ingest_specs(_parse_args(base))
    specs = _ingest_specs(_parse_args([*base, "--allow-replay-standby"]))
    assert [name for _, name, _ in specs] == ["dnse", "replay"]


def test_standby_polls_only_its_subset() -> None:
    args = _parse_args(
        [
            "ingest",
            "--primary",
            "dnse",
            "--standby",
            "rest_poll",
            "--symbols",
            "fpt,hpg,ceo,vn30f1m,vnindex",
            "--standby-symbols",
            "fpt,vn30f1m,vnindex",
        ]
    )
    sources = build_ingest_sources(args, _ingest_specs(args), VN)
    stream, poll = sources
    assert isinstance(stream, DnseStreamSource)
    assert isinstance(poll, RestPollSource)
    assert [symbol for shard in stream.shards for symbol in shard.trade_symbols] == [
        "FPT",
        "HPG",
        "CEO",
        "41I1GC000",
    ]
    assert list(poll.symbols) == ["FPT", "41I1GC000"]


def test_standby_defaults_to_all_symbols() -> None:
    market = VnMarket(["FPT", "HPG"], INSTRUMENTS)
    assert list(market.standby_symbols) == ["FPT", "HPG"]

    args = _parse_args(
        [
            "ingest",
            "--primary",
            "dnse",
            "--standby",
            "rest_poll",
            "--symbols",
            "fpt,hpg,vn30f1m,vnindex",
        ]
    )
    sources = build_ingest_sources(args, _ingest_specs(args), VN)
    stream, poll = sources
    assert isinstance(stream, DnseStreamSource)
    assert isinstance(poll, RestPollSource)
    assert [symbol for shard in stream.shards for symbol in shard.trade_symbols] == [
        "FPT",
        "HPG",
        "41I1GC000",
    ]
    assert list(poll.symbols) == ["FPT", "HPG", "41I1GC000"]


def test_standby_symbol_outside_symbols_is_rejected() -> None:
    args = _parse_args(
        [
            "ingest",
            "--primary",
            "dnse",
            "--standby",
            "rest_poll",
            "--symbols",
            "fpt,hpg",
            "--standby-symbols",
            "fpt,ceo",
        ]
    )
    with pytest.raises(ValueError, match=r"--standby-symbols.*--symbols.*CEO") as exc_info:
        build_ingest_sources(args, _ingest_specs(args), VN)
    assert "CEO" in str(exc_info.value)

    # Alias resolved before subset check: VN30F1M -> 41I1GC000 is allowed when primary has VN30F1M
    assert resolve_standby_symbols(
        ["FPT", "41I1GC000"], ["FPT", "41I1GC000"], {"VN30F1M": "41I1GC000"}
    ) == ["FPT", "41I1GC000"]
    # And rejected when resolved target is not in primary symbols
    with pytest.raises(ValueError, match=r"--standby-symbols.*--symbols.*41I1GC000"):
        resolve_standby_symbols(["FPT", "VN30F1M"], ["FPT"], {"VN30F1M": "41I1GC000"})


def test_standby_alias_resolves_once() -> None:
    load_calls = 0

    def load_aliases(_day: date) -> dict[str, str]:
        nonlocal load_calls
        load_calls += 1
        return {"VN30F1M": "41I1GC000"}

    resolver = AliasResolver(load_aliases)
    settings = Settings.from_env()

    @contextmanager
    def fake_connect(_settings: Settings):  # type: ignore[no-untyped-def]
        yield MagicMock()

    with (
        patch("gemtrade_data.cli.connect", fake_connect),
        patch("gemtrade_data.cli.load_instruments", return_value=INSTRUMENTS),
        patch("gemtrade_data.cli.seed_missing_references"),
    ):
        market = load_vn_market(
            settings,
            ["FPT", "HPG", "VN30F1M", "41I1GC000"],
            alias_resolver=resolver,
            trading_date=date(2026, 12, 17),
            standby_requested=["FPT", "VN30F1M", "41I1GC000"],
        )

    assert load_calls == 1
    assert market.symbols == ["FPT", "HPG", "41I1GC000"]
    assert list(market.standby_symbols) == ["FPT", "41I1GC000"]


def test_poll_interval_uses_subset() -> None:
    all_symbols = [f"S{idx:04d}" for idx in range(1600)]
    subset = all_symbols[:440]
    many_instruments = {sym: InstrumentMeta(sym, "stock", "HOSE", 0) for sym in all_symbols}

    def load_many(
        requested: Sequence[str],
        standby_requested: Sequence[str] | None = None,
    ) -> VnMarket:
        standby = resolve_standby_symbols(standby_requested, requested, {})
        return VnMarket(list(requested), many_instruments, standby_symbols=standby)

    vn = VnContext(load_market=load_many, session=lambda _now: True)
    args = _parse_args(
        [
            "ingest",
            "--primary",
            "dnse",
            "--standby",
            "rest_poll",
            "--symbols",
            ",".join(all_symbols),
            "--foreign-exchanges",
            "",
            "--standby-symbols",
            ",".join(subset),
        ]
    )
    sources = build_ingest_sources(args, _ingest_specs(args), vn)
    poll = sources[1]
    assert isinstance(poll, RestPollSource)
    assert len(poll.symbols) == 440
    assert poll.interval_s == pytest.approx(poll_interval_s(440))
    assert poll.interval_s < poll_interval_s(1600)


def test_standby_symbols_rejected_when_standby_is_none_or_replay(tmp_path: Path) -> None:
    none_args = _parse_args(
        [
            "ingest",
            "--primary",
            "dnse",
            "--standby",
            "none",
            "--symbols",
            "fpt,hpg",
            "--standby-symbols",
            "fpt",
        ]
    )
    with pytest.raises(ValueError, match=r"--standby-symbols.*rest_poll"):
        _ingest_specs(none_args)

    replay = tmp_path / "ticks.parquet"
    replay_args = _parse_args(
        [
            "ingest",
            "--primary",
            "dnse",
            "--standby",
            "replay",
            "--replay-file",
            str(replay),
            "--allow-replay-standby",
            "--symbols",
            "fpt,hpg",
            "--standby-symbols",
            "fpt",
        ]
    )
    with pytest.raises(ValueError, match=r"--standby-symbols.*rest_poll"):
        _ingest_specs(replay_args)


def test_startup_seeds_only_the_standby_subset(capsys: pytest.CaptureFixture[str]) -> None:
    recorded_symbols: list[list[str]] = []

    def fake_seed_reference(
        _conn: object,
        _source: object,
        *,
        trading_date: date,
        symbols: Sequence[str] | None = None,
    ) -> JobOutcome:
        del trading_date
        recorded_symbols.append(list(symbols) if symbols is not None else [])
        return JobOutcome(rows=0, status="success", detail={})

    @contextmanager
    def fake_connect(_settings: Settings):  # type: ignore[no-untyped-def]
        yield MagicMock()

    resolver = AliasResolver(lambda _day: {"VN30F1M": "41I1GC000"})
    settings = Settings.from_env()
    with (
        patch("gemtrade_data.cli.connect", fake_connect),
        patch("gemtrade_data.cli.load_instruments", return_value=INSTRUMENTS),
        patch("gemtrade_data.cli.build_secdefs", return_value=MagicMock()),
        patch("gemtrade_data.cli.seed_reference", side_effect=fake_seed_reference),
    ):
        load_vn_market(
            settings,
            ["FPT", "HPG", "CEO", "VN30F1M"],
            alias_resolver=resolver,
            trading_date=date(2026, 12, 17),
            standby_requested=["FPT", "VN30F1M"],
        )

    assert recorded_symbols == [["FPT", "41I1GC000"]]
    err = capsys.readouterr().err
    assert (
        "ingest: seed-reference skipped for 2 symbols outside --standby-symbols; "
        "the 06:00 job covers them" in err
    )


def test_startup_seeds_everything_without_a_subset(capsys: pytest.CaptureFixture[str]) -> None:
    recorded_symbols: list[list[str]] = []

    def fake_seed_reference(
        _conn: object,
        _source: object,
        *,
        trading_date: date,
        symbols: Sequence[str] | None = None,
    ) -> JobOutcome:
        del trading_date
        recorded_symbols.append(list(symbols) if symbols is not None else [])
        return JobOutcome(rows=0, status="success", detail={})

    @contextmanager
    def fake_connect(_settings: Settings):  # type: ignore[no-untyped-def]
        yield MagicMock()

    resolver = AliasResolver(lambda _day: {"VN30F1M": "41I1GC000"})
    settings = Settings.from_env()
    with (
        patch("gemtrade_data.cli.connect", fake_connect),
        patch("gemtrade_data.cli.load_instruments", return_value=INSTRUMENTS),
        patch("gemtrade_data.cli.build_secdefs", return_value=MagicMock()),
        patch("gemtrade_data.cli.seed_reference", side_effect=fake_seed_reference),
    ):
        load_vn_market(
            settings,
            ["FPT", "HPG", "CEO", "VN30F1M"],
            alias_resolver=resolver,
            trading_date=date(2026, 12, 17),
        )
        load_vn_market(
            settings,
            ["FPT", "HPG", "CEO", "VN30F1M"],
            alias_resolver=resolver,
            trading_date=date(2026, 12, 17),
            standby_requested=["FPT", "HPG", "CEO", "VN30F1M"],
        )

    assert recorded_symbols == [
        ["FPT", "HPG", "CEO", "41I1GC000"],
        ["FPT", "HPG", "CEO", "41I1GC000"],
    ]
    err = capsys.readouterr().err
    assert "seed-reference skipped" not in err


def test_symbols_and_standby_symbols_share_normaliser() -> None:
    lower_primary = _parse_args(
        [
            "ingest",
            "--primary",
            "dnse",
            "--standby",
            "rest_poll",
            "--symbols",
            " fpt , vnm ",
            "--standby-symbols",
            " FPT ",
        ]
    )
    assert lower_primary.symbols == ["FPT", "VNM"]
    assert lower_primary.standby_symbols == ["FPT"]
    assert resolve_standby_symbols(lower_primary.standby_symbols, lower_primary.symbols, {}) == [
        "FPT"
    ]

    lower_standby = _parse_args(
        [
            "ingest",
            "--primary",
            "dnse",
            "--standby",
            "rest_poll",
            "--symbols",
            "FPT,VNM",
            "--standby-symbols",
            " fpt ",
        ]
    )
    assert lower_standby.symbols == ["FPT", "VNM"]
    assert lower_standby.standby_symbols == ["FPT"]
    assert resolve_standby_symbols(lower_standby.standby_symbols, lower_standby.symbols, {}) == [
        "FPT"
    ]


def test_binance_symbols_normalised_without_breaking_stream_url() -> None:
    args = _parse_args(
        [
            "ingest",
            "--primary",
            "binance",
            "--symbols",
            " btcusdt , ethusdt ",
        ]
    )
    assert args.symbols == ["BTCUSDT", "ETHUSDT"]
    assert binance_stream_url(args.symbols).endswith("streams=btcusdt@trade/ethusdt@trade")

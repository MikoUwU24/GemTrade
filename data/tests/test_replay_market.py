import asyncio
from pathlib import Path

import pytest

from gemtrade_data.cli import (
    VnContext,
    _ingest_specs,
    _parse_args,
    _source_market,
    build_ingest_sources,
)
from gemtrade_data.contracts._generated import SessionEvent, Side, Tick
from gemtrade_data.marketdata.parquet_ticks import read_ticks_parquet, write_ticks_parquet
from gemtrade_data.marketdata.replay import build_replay_file, default_replay_market
from gemtrade_data.realtime.sources import ReplaySource


def _tick(sym: str, ts: int, seq: int | None = None, src: str = "dnse") -> Tick:
    return Tick(v=1, src=src, sym=sym, ts=ts, px=100, vol=10, side=Side.B, seq=seq)


def test_vn_recordings_without_prefix_replay_as_hose() -> None:
    """I4: a DNSE recording has bare VN symbols; 'FPT' is not a market."""
    assert default_replay_market([_tick("FPT", 1), _tick("VNINDEX", 2)]) == "HOSE"
    assert default_replay_market([_tick("BINANCE:BTCUSDT", 1)]) == "BINANCE"


def _write(path: Path, ticks: list[Tick]) -> Path:
    write_ticks_parquet(path, ticks)
    return path


def test_replay_source_announces_hose_for_a_vn_file(tmp_path: Path) -> None:
    path = _write(tmp_path / "vn.parquet", [_tick("FPT", 1_000, 1)])

    async def first() -> object:
        stream = ReplaySource(path, speed=60).stream()
        item = await anext(stream)
        await stream.aclose()  # type: ignore[attr-defined]
        return item

    event = asyncio.run(first())
    assert isinstance(event, SessionEvent)
    assert event.market == "HOSE"


def test_ingest_replay_market_flag_reaches_both_replay_sources(tmp_path: Path) -> None:
    primary = _write(tmp_path / "a.parquet", [_tick("FPT", 1_000, 1)])
    standby = _write(tmp_path / "b.parquet", [_tick("FPT", 1_000, 1)])
    args = _parse_args(
        [
            "ingest",
            "--primary",
            "replay",
            "--replay-file",
            str(primary),
            "--standby",
            "replay",
            "--standby-file",
            str(standby),
            "--replay-market",
            "HNX",
        ]
    )

    vn = VnContext(load_market=lambda _symbols: pytest.fail("no VN source"), session=bool)
    sources = build_ingest_sources(args, _ingest_specs(args), vn)
    assert [source.market for source in sources] == ["HNX", "HNX"]  # type: ignore[attr-defined]
    assert _source_market("replay", primary, args.replay_market) == "HNX"
    assert _source_market("replay", primary, None) == "HOSE"


def test_build_replay_merges_archived_files_in_time_order_without_seq_repeats(
    tmp_path: Path,
) -> None:
    day = tmp_path / "bronze" / "dnse" / "ticks" / "dt=2026-11-25"
    day.mkdir(parents=True)
    _write(day / "2-3.parquet", [_tick("FPT", 3_000, 30), _tick("FPT", 2_000, 20)])
    _write(day / "1-2.parquet", [_tick("FPT", 1_000, 10), _tick("FPT", 2_000, 20)])
    _write(day / "0-1.parquet", [_tick("VNINDEX", 1_500, None), _tick("VNINDEX", 1_500, None)])
    (day / "9-9.parquet.tmp").write_bytes(b"half written")
    out = tmp_path / "replay.parquet"

    count = build_replay_file(day, out)

    ticks = read_ticks_parquet(out)
    assert count == len(ticks) == 5
    assert [(tick.sym, tick.ts) for tick in ticks] == [
        ("FPT", 1_000),
        ("VNINDEX", 1_500),
        ("VNINDEX", 1_500),
        ("FPT", 2_000),
        ("FPT", 3_000),
    ]


def test_build_replay_without_files_explains_where_it_looked(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="no archived ticks"):
        build_replay_file(tmp_path / "missing", tmp_path / "out.parquet")


def test_md_build_replay_cli_reads_the_archiver_layout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from gemtrade_data.cli import main

    day = tmp_path / "bronze" / "dnse" / "ticks" / "dt=2026-11-25"
    day.mkdir(parents=True)
    _write(day / "1-2.parquet", [_tick("FPT", 1_000, 10)])
    monkeypatch.setenv("BRONZE_URI", f"file://{tmp_path}")
    out = tmp_path / "replay.parquet"
    assert (
        main(["md", "build-replay", "--src", "dnse", "--date", "2026-11-25", "--out", str(out)])
        == 0
    )
    assert len(read_ticks_parquet(out)) == 1


def test_build_replay_keeps_index_snapshots_that_repeat_the_cumulative_volume(
    tmp_path: Path,
) -> None:
    """An index snapshot repeats `seq` (cumulative volume) while its value moves."""
    day = tmp_path / "dt=2026-11-25"
    day.mkdir()
    snapshots = [
        Tick(
            v=1,
            src="dnse",
            sym="VNINDEX",
            ts=1_000 + step,
            px=125_000 + step,
            vol=0,
            side=Side.U,
            seq=7,
        )
        for step in range(3)
    ]
    _write(day / "a.parquet", snapshots)
    out = tmp_path / "replay.parquet"
    assert build_replay_file(day, out) == 3
    assert [tick.px for tick in read_ticks_parquet(out)] == [125_000, 125_001, 125_002]

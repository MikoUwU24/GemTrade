from datetime import UTC, date, datetime
from pathlib import Path

import pyarrow.parquet as pq
import pytest

from gemtrade_data.bronze import BronzeWriter

FIXED_NOW = datetime(2024, 3, 6, 1, 2, 3, tzinfo=UTC)
RECORDS: list[dict[str, object]] = [
    {"Symbol": "FPT", "Open": "28600"},
    {"Symbol": "FPT", "Open": "28700"},
]


def make_writer(tmp_path: Path) -> BronzeWriter:
    return BronzeWriter(f"file://{tmp_path}", now=lambda: FIXED_NOW)


def write(
    writer: BronzeWriter, records: list[dict[str, object]], run_id: str = "run1"
) -> str | None:
    return writer.write("ssi_fcdata", "ohlcv_1d", date(2024, 3, 5), records, run_id)


def test_write_path_layout(tmp_path: Path) -> None:
    uri = write(make_writer(tmp_path), RECORDS)
    assert uri is not None
    assert uri.endswith("bronze/ssi_fcdata/ohlcv_1d/dt=2024-03-05/run1.parquet")


def test_roundtrip_adds_deterministic_ingested_at(tmp_path: Path) -> None:
    uri = write(make_writer(tmp_path), RECORDS)
    assert uri is not None
    table = pq.read_table(uri.removeprefix("file://"))
    assert table.num_rows == 2
    assert table.column("_ingested_at").to_pylist() == [FIXED_NOW.isoformat()] * 2
    assert table.column("Open").to_pylist() == ["28600", "28700"]


def test_empty_records_writes_nothing(tmp_path: Path) -> None:
    assert write(make_writer(tmp_path), []) is None
    assert not (tmp_path / "bronze").exists()


def test_refuses_overwrite(tmp_path: Path) -> None:
    writer = make_writer(tmp_path)
    uri = write(writer, RECORDS)
    assert uri is not None
    with pytest.raises(FileExistsError):
        write(writer, [{"Symbol": "OTHER"}])
    table = pq.read_table(uri.removeprefix("file://"))
    assert table.column("Symbol").to_pylist() == ["FPT", "FPT"]


def test_mixed_types_and_none_keep_data(tmp_path: Path) -> None:
    records: list[dict[str, object]] = [
        {"Open": "28600", "Volume": 100},
        {"Open": None, "Volume": "n/a"},
        {"Open": 28800.5, "Volume": None},
    ]
    uri = write(make_writer(tmp_path), records)
    assert uri is not None
    table = pq.read_table(uri.removeprefix("file://"))
    assert table.num_rows == 3
    assert table.column("Open").to_pylist() == ["28600", None, "28800.5"]
    assert table.column("Volume").to_pylist() == ["100", "n/a", None]


def test_later_row_extra_key_survives(tmp_path: Path) -> None:
    records: list[dict[str, object]] = [{"a": "1"}, {"a": "2", "b": "3"}]
    uri = write(make_writer(tmp_path), records)
    assert uri is not None
    table = pq.read_table(uri.removeprefix("file://"))
    assert table.column("b").to_pylist() == [None, "3"]


def test_failed_write_leaves_no_file_and_retry_succeeds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    writer = make_writer(tmp_path)

    def boom(*_args: object, **_kwargs: object) -> None:
        raise OSError("disk full")

    with monkeypatch.context() as patch:
        patch.setattr(pq, "write_table", boom)
        with pytest.raises(OSError, match="disk full"):
            write(writer, RECORDS)
    assert list(tmp_path.rglob("*.parquet")) == []
    assert write(writer, RECORDS) is not None

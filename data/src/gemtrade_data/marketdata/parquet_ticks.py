from collections.abc import Sequence
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

from gemtrade_data.contracts._generated import Tick

TICK_SCHEMA = pa.schema(
    [
        ("v", pa.int32()),
        ("src", pa.string()),
        ("sym", pa.string()),
        ("ts", pa.int64()),
        ("px", pa.int64()),
        ("vol", pa.int64()),
        ("side", pa.string()),
        ("seq", pa.int64()),
    ]
)


def ticks_table(ticks: Sequence[Tick]) -> pa.Table:
    columns: dict[str, list[object]] = {name: [] for name in TICK_SCHEMA.names}
    for tick in ticks:
        row = tick.model_dump(mode="json")
        for name in TICK_SCHEMA.names:
            columns[name].append(row[name])
    return pa.table(columns, schema=TICK_SCHEMA)


def write_ticks_parquet(path: Path, ticks: Sequence[Tick]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(ticks_table(ticks), path)


def read_ticks_parquet(path: Path) -> list[Tick]:
    rows = pq.read_table(path).to_pylist()
    return [Tick.model_validate(row) for row in rows]

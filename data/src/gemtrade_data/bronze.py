from collections.abc import Callable, Sequence
from datetime import UTC, date, datetime

import fsspec
import pyarrow as pa
import pyarrow.parquet as pq
from fsspec.implementations.local import LocalFileSystem

from gemtrade_data.adapters.base import RawRecord

INGESTED_AT_COLUMN = "_ingested_at"


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _stringify(records: Sequence[RawRecord]) -> list[RawRecord]:
    return [
        {key: None if value is None else str(value) for key, value in r.items()} for r in records
    ]


def _to_table(records: Sequence[RawRecord]) -> pa.Table:
    try:
        return pa.Table.from_pylist(list(records))
    except (pa.ArrowInvalid, pa.ArrowTypeError):
        # Bronze keeps the data over the types: mixed-type columns become strings.
        return pa.Table.from_pylist(_stringify(records))


class BronzeWriter:
    """Append-only raw store: one immutable parquet file per (source, dataset, dt, run)."""

    def __init__(
        self,
        root_uri: str,
        storage_options: dict[str, object] | None = None,
        now: Callable[[], datetime] = _utc_now,
    ) -> None:
        self._root_uri = root_uri.rstrip("/")
        self._storage_options = storage_options or {}
        self._now = now

    def write(
        self,
        source: str,
        dataset: str,
        dt: date,
        records: Sequence[RawRecord],
        run_id: str,
    ) -> str | None:
        if not records:
            return None
        ingested_at = self._now().astimezone(UTC).isoformat()
        stamped = [{**record, INGESTED_AT_COLUMN: ingested_at} for record in records]
        table = _to_table(stamped)

        uri = f"{self._root_uri}/bronze/{source}/{dataset}/dt={dt.isoformat()}/{run_id}.parquet"
        fs, path = fsspec.core.url_to_fs(uri, **self._storage_options)
        fs.makedirs(path.rsplit("/", 1)[0], exist_ok=True)
        if isinstance(fs, LocalFileSystem):
            # "xb" makes the exclusive create atomic, so concurrent runs cannot overwrite.
            mode = "xb"
        else:
            # Object stores have no exclusive create; this check-then-write can race.
            if fs.exists(path):
                raise FileExistsError(f"bronze file already exists, never overwritten: {uri}")
            mode = "wb"
        with fs.open(path, mode) as handle:
            pq.write_table(table, handle)
        return uri

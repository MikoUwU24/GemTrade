import contextlib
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


def _normalise(records: Sequence[RawRecord]) -> list[RawRecord]:
    # from_pylist reads column names from the first row only, so later keys would be lost.
    columns = list(dict.fromkeys(key for record in records for key in record))
    return [{column: record.get(column) for column in columns} for record in records]


def _stringify(records: Sequence[RawRecord]) -> list[RawRecord]:
    return [
        {key: None if value is None else str(value) for key, value in record.items()}
        for record in records
    ]


def _to_table(records: Sequence[RawRecord]) -> pa.Table:
    rows = _normalise(records)
    try:
        return pa.Table.from_pylist(rows)
    except (pa.ArrowInvalid, pa.ArrowTypeError):
        # Bronze keeps the data over the types: mixed-type columns become strings.
        return pa.Table.from_pylist(_stringify(rows))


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
            # Opened first: only a file this call created may be cleaned up below.
            try:
                pq.write_table(table, handle)
            except BaseException:
                # A truncated file would block every retry of this run_id via FileExistsError.
                handle.close()
                with contextlib.suppress(OSError):  # cleanup must not mask the write error
                    fs.rm(path)
                raise
        return uri

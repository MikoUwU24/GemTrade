from collections.abc import Mapping
from typing import Any

import redis

from gemtrade_data.contracts._generated import Tick
from gemtrade_data.marketdata.bus import TICK_STREAM

_INT_TICK_FIELDS = ("v", "ts", "px", "vol", "seq")

StreamEntries = list[tuple[str, dict[str, str] | None]]


def parse_tick(fields: Mapping[str, str]) -> Tick:
    """`md:ticks` stores every field as a string; the Tick model is strict about ints."""
    values: dict[str, Any] = dict(fields)
    for name in _INT_TICK_FIELDS:
        if name in values:
            values[name] = int(values[name])
    return Tick.model_validate(values)


def stream_id_key(entry_id: str) -> tuple[int, int]:
    millis, _, sequence = entry_id.partition("-")
    return (int(millis), int(sequence or 0))


def ensure_group(client: redis.Redis, group: str) -> None:
    try:
        client.xgroup_create(TICK_STREAM, group, id="$", mkstream=True)
    except redis.ResponseError as exc:
        if "BUSYGROUP" not in str(exc):
            raise


def read_group(
    client: redis.Redis, group: str, consumer: str, cursor: str, count: int, block_ms: int | None
) -> StreamEntries:
    """One XREADGROUP on `md:ticks`: cursor `0`-style ids replay this consumer's pending
    entries, `>` reads new ones."""
    response = client.xreadgroup(
        group, consumer, {TICK_STREAM: cursor}, count=count, block=block_ms
    )
    if not response:
        return []
    streams = response.items() if isinstance(response, dict) else response
    return [entry for _, stream_entries in streams for entry in _entries(stream_entries)]


def _entries(stream_entries: Any) -> StreamEntries:
    return [(str(entry_id), fields) for entry_id, fields in stream_entries]

"""Per-(symbol, trading date) high-water mark of the published DNSE `seq`.

DNSE `seq` is `totalVolumeTraded`: it grows with every trade of a symbol and restarts each
trading day, identically over the stream and REST. A trade whose `seq` is not above the
highest one already published was published already (by this source, by the other DNSE-backed
source before a switch, or by a previous ingestor process), so the mark is the boundary dedupe
for DNSE feeds (architecture §5.7.1). The marks live in Valkey `ingest:seq:{date}` so a restart
resumes from them.
"""

import datetime
from collections.abc import Mapping
from dataclasses import dataclass

import redis

from gemtrade_data.contracts._generated import Tick
from gemtrade_data.marketdata.clock import VIETNAM_TZ

SEQ_KEY_PREFIX = "ingest:seq:"
# Long enough to resume after a weekend outage of the ingestor, short enough to self-clean.
SEQ_TTL_S = 4 * 24 * 3600
MS_PER_SECOND = 1000


@dataclass(frozen=True, slots=True)
class SeqMark:
    seq: int
    ts: int

    def encode(self) -> str:
        return f"{self.seq}:{self.ts}"

    @classmethod
    def decode(cls, raw: str) -> "SeqMark":
        seq, _, ts = raw.partition(":")
        return cls(int(seq), int(ts))


SeqMarks = Mapping[datetime.date, Mapping[str, SeqMark]]


def seq_key(day: datetime.date) -> str:
    return f"{SEQ_KEY_PREFIX}{day.isoformat()}"


def vn_date(ts_ms: int) -> datetime.date:
    return datetime.datetime.fromtimestamp(ts_ms / MS_PER_SECOND, VIETNAM_TZ).date()


def load_seq_marks(client: redis.Redis, day: datetime.date) -> dict[str, SeqMark]:
    stored = client.hgetall(seq_key(day))
    return {_text(sym): SeqMark.decode(_text(raw)) for sym, raw in stored.items()}


def _text(value: str | bytes) -> str:
    return value.decode() if isinstance(value, bytes) else value


class SeqHighWater:
    """Admits a tick only when its `seq` is above the mark of its (symbol, VN date).

    Ticks without `seq` (other feeds) or without volume (an index snapshot repeats the
    cumulative volume while its value moves) cannot double count and always pass.
    """

    def __init__(self, initial: SeqMarks | None = None) -> None:
        self._marks: dict[tuple[str, datetime.date], SeqMark] = {
            (sym, day): mark for day, rows in (initial or {}).items() for sym, mark in rows.items()
        }
        self._changed: dict[tuple[str, datetime.date], SeqMark] = {}

    def admit(self, tick: Tick) -> bool:
        if tick.seq is None or tick.vol == 0:
            return True
        key = (tick.sym, vn_date(tick.ts))
        mark = self._marks.get(key)
        if mark is not None and tick.seq <= mark.seq:
            return False
        self._marks[key] = self._changed[key] = SeqMark(tick.seq, tick.ts)
        return True

    def mark(self, sym: str, day: datetime.date) -> SeqMark | None:
        return self._marks.get((sym, day))

    def take_changes(self) -> dict[datetime.date, dict[str, SeqMark]]:
        """Marks moved since the last call, grouped by trading date, for persisting."""
        changes: dict[datetime.date, dict[str, SeqMark]] = {}
        for (sym, day), mark in self._changed.items():
            changes.setdefault(day, {})[sym] = mark
        self._changed = {}
        return changes

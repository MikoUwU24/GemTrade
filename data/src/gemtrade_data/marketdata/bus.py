from collections.abc import Sequence

import redis

from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, SourceSwitchEvent, Tick
from gemtrade_data.realtime.seq_marks import SEQ_TTL_S, SeqMarks, seq_key

TICK_STREAM = "md:ticks"
SYS_CHANNEL = "sys:session"
DEFAULT_MAXLEN = 2_000_000


def _fields(tick: Tick) -> dict[str, str]:
    return {k: str(v) for k, v in tick.model_dump(mode="json", exclude_none=True).items()}


def _entry_id(raw: object) -> str:
    return raw.decode() if isinstance(raw, bytes) else str(raw)


class BusFullError(RuntimeError):
    """Valkey rejected a write because it reached maxmemory."""


class TickBus:
    def __init__(
        self,
        client: redis.Redis,
        stream: str = TICK_STREAM,
        maxlen: int = DEFAULT_MAXLEN,
        # Approximate trimming (`~`) is cheaper in production; tests pass False to get an
        # exact length they can assert on.
        approximate: bool = True,
    ) -> None:
        self._client = client
        self._stream = stream
        self._maxlen = maxlen
        self._approximate = approximate

    def publish_tick(self, tick: Tick) -> str:
        try:
            entry_id = self._client.xadd(
                self._stream,
                _fields(tick),  # type: ignore[arg-type]  # redis stubs make dict invariant
                maxlen=self._maxlen,
                approximate=self._approximate,
            )
        except redis.ResponseError as exc:
            self._raise_if_full(exc)
            raise
        return _entry_id(entry_id)

    def publish_ticks(self, ticks: Sequence[Tick], seq_marks: SeqMarks | None = None) -> list[str]:
        """XADD every tick in one pipelined round trip, in order; returns the entry ids.

        `seq_marks` (DNSE high-water marks reached by these ticks) go into the same MULTI, so
        a restart never resumes from a mark behind what is already in the stream.
        """
        pipe = self._client.pipeline(transaction=bool(seq_marks))
        for tick in ticks:
            pipe.xadd(
                self._stream,
                _fields(tick),  # type: ignore[arg-type]  # redis stubs make dict invariant
                maxlen=self._maxlen,
                approximate=self._approximate,
            )
        for day, marks in (seq_marks or {}).items():
            key = seq_key(day)
            pipe.hset(key, mapping={sym: mark.encode() for sym, mark in marks.items()})
            pipe.expire(key, SEQ_TTL_S)
        try:
            results = pipe.execute()
        except redis.ResponseError as exc:
            self._raise_if_full(exc)
            raise
        return [_entry_id(entry_id) for entry_id in results[: len(ticks)]]

    def publish_sys(self, message: SessionEvent | ClockEvent | SourceSwitchEvent) -> int:
        try:
            # by_alias: SourceSwitchEvent stores `from` as `from_` (reserved word in Python).
            payload = message.model_dump_json(by_alias=True)
            return int(self._client.publish(SYS_CHANNEL, payload))
        except redis.ResponseError as exc:
            self._raise_if_full(exc)
            raise

    def _raise_if_full(self, exc: redis.ResponseError) -> None:
        if not str(exc).upper().startswith("OOM"):
            return
        raise BusFullError(
            "Valkey refused the write: maxmemory reached (noeviction). "
            f"Trim the stream with `XTRIM {self._stream} MAXLEN 0` or raise maxmemory."
        ) from exc

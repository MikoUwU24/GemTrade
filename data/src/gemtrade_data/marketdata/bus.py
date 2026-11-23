import redis

from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, SourceSwitchEvent, Tick

TICK_STREAM = "md:ticks"
SYS_CHANNEL = "sys:session"
DEFAULT_MAXLEN = 2_000_000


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
        fields = {k: str(v) for k, v in tick.model_dump(mode="json", exclude_none=True).items()}
        try:
            entry_id = self._client.xadd(
                self._stream,
                fields,  # type: ignore[arg-type]  # redis stubs make dict invariant
                maxlen=self._maxlen,
                approximate=self._approximate,
            )
        except redis.ResponseError as exc:
            self._raise_if_full(exc)
            raise
        return entry_id.decode() if isinstance(entry_id, bytes) else str(entry_id)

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

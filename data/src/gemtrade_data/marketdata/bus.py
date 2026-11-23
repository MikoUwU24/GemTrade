import redis

from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, Tick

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
            raise self._translate(exc) from exc
        return str(entry_id)

    def publish_sys(self, message: SessionEvent | ClockEvent) -> int:
        try:
            return int(self._client.publish(SYS_CHANNEL, message.model_dump_json()))
        except redis.ResponseError as exc:
            raise self._translate(exc) from exc

    def _translate(self, exc: redis.ResponseError) -> Exception:
        if str(exc).upper().startswith("OOM"):
            return BusFullError(
                "Valkey refused the write: maxmemory reached (noeviction). "
                f"Trim the stream with `XTRIM {self._stream} MAXLEN 0` or raise maxmemory."
            )
        return exc

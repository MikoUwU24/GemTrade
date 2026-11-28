class Coalescer:
    """Keeps only the newest payload per key and releases it at most once per interval."""

    def __init__(self, min_interval_ms: int = 1000) -> None:
        self._min_interval_ms = min_interval_ms
        self._pending: dict[str, str] = {}
        self._last_sent_ms: dict[str, int] = {}

    def offer(self, key: str, payload: str, now_ms: int) -> None:
        del now_ms  # the release time is decided in `due`; kept for a uniform call site
        self._pending[key] = payload

    def discard(self, key: str) -> None:
        """Forget a pending payload, e.g. after a fresher one was published out of band."""
        self._pending.pop(key, None)

    def due(self, now_ms: int) -> list[tuple[str, str]]:
        ready = [
            key
            for key in self._pending
            if key not in self._last_sent_ms
            or now_ms < self._last_sent_ms[key]
            or now_ms - self._last_sent_ms[key] >= self._min_interval_ms
        ]
        released = [(key, self._pending.pop(key)) for key in ready]
        for key in ready:
            self._last_sent_ms[key] = now_ms
        return released

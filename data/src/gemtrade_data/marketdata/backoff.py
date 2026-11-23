import random
from collections.abc import Iterator

DEFAULT_BASE_SEC = 1.0
DEFAULT_CAP_SEC = 30.0
DEFAULT_JITTER = 0.3


def backoff_delays(
    base: float = DEFAULT_BASE_SEC,
    cap: float = DEFAULT_CAP_SEC,
    jitter: float = DEFAULT_JITTER,
    rng: random.Random | None = None,
) -> Iterator[float]:
    """Yield reconnect delays doubling from `base` up to `cap`, each jittered by +-`jitter`."""
    source = rng or random.Random()
    delay = base
    while True:
        yield delay * source.uniform(1 - jitter, 1 + jitter)
        delay = min(delay * 2, cap)

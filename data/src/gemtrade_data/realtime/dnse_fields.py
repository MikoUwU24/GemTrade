"""Shared wire parsing for DNSE trades, phases and foreign snapshots."""

import datetime
from collections.abc import Mapping

from gemtrade_data.marketdata.clock import VIETNAM_TZ

MS_PER_SECOND = 1000
NANOS_PER_MS = 1_000_000
EPOCH_MS_THRESHOLD = 10**12
REST_TIME_FORMAT = "%Y-%m-%d %H:%M:%S.%f"
EPOCH = datetime.datetime(1970, 1, 1, tzinfo=datetime.UTC)
ONE_MS = datetime.timedelta(milliseconds=1)


class UnmappableMessageError(ValueError):
    """A payload GemTrade does not turn into an event; `reason` is the counter key."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def parse_dnse_time(value: object) -> int:
    """Epoch ms UTC from protobuf `{Seconds, Nanos}`, a GMT+7 REST string or epoch s/ms."""
    if isinstance(value, Mapping):
        seconds = value.get("Seconds", value.get("seconds"))
        nanos = value.get("Nanos", value.get("nanos", 0))
        if isinstance(seconds, int) and isinstance(nanos, int) and seconds > 0:
            return seconds * MS_PER_SECOND + nanos // NANOS_PER_MS
        raise UnmappableMessageError("bad_time")
    if isinstance(value, bool):
        raise UnmappableMessageError("bad_time")
    if isinstance(value, int | float) and value > 0:
        return int(value) if value >= EPOCH_MS_THRESHOLD else int(value * MS_PER_SECOND)
    if isinstance(value, str):
        return _parse_time_text(value)
    raise UnmappableMessageError("bad_time")


def _parse_time_text(text: str) -> int:
    try:
        parsed = datetime.datetime.strptime(text, REST_TIME_FORMAT)
    except ValueError:
        try:
            parsed = datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            raise UnmappableMessageError("bad_time") from None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=VIETNAM_TZ)
    return (parsed - EPOCH) // ONE_MS

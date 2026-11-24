"""Pure checks the live DNSE test applies to real stream data (unit-tested offline)."""

import datetime
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass

from gemtrade_data.contracts._generated import Side, Tick
from gemtrade_data.marketdata.clock import VIETNAM_TZ

WEEKEND_START = 5
# Continuous matching with a margin from ATO (09:15), lunch (11:30-13:00) and ATC (14:30).
CONTINUOUS_WINDOWS = (
    (datetime.time(9, 20), datetime.time(11, 25)),
    (datetime.time(13, 5), datetime.time(14, 25)),
)
WINDOW_TEXT = "09:20-11:25 or 13:05-14:25 VN on a weekday"


@dataclass(frozen=True)
class ReceivedTick:
    tick: Tick
    received_ms: int


def trading_window_skip_reason(now: datetime.datetime) -> str | None:
    """Why trade assertions cannot run now, or None inside continuous matching hours."""
    local = now.astimezone(VIETNAM_TZ)
    if local.weekday() >= WEEKEND_START:
        return f"weekend ({local:%a %H:%M} VN); data assertions need {WINDOW_TEXT}"
    if any(start <= local.time() < end for start, end in CONTINUOUS_WINDOWS):
        return None
    return f"outside continuous matching ({local:%H:%M} VN); data assertions need {WINDOW_TEXT}"


def volume_mismatches(ticks: Iterable[Tick], volume_units: Mapping[str, int]) -> list[str]:
    """Per symbol: the volume of every trade after the first must add up to the growth of the
    cumulative `seq` times the volume unit (within one lot). A dropped trade or a wrong unit
    shows here."""
    by_symbol: dict[str, list[Tick]] = defaultdict(list)
    for tick in ticks:
        if tick.seq is not None and tick.sym in volume_units:
            by_symbol[tick.sym].append(tick)
    problems = []
    for sym, rows in sorted(by_symbol.items()):
        rows.sort(key=lambda tick: tick.seq or 0)
        unit = volume_units[sym]
        traded = sum(tick.vol for tick in rows[1:])
        expected = ((rows[-1].seq or 0) - (rows[0].seq or 0)) * unit
        if abs(traded - expected) > unit:
            problems.append(
                f"{sym}: sum(vol)={traded} but delta(totalVolumeTraded) x {unit} = {expected} "
                f"over {len(rows)} trades"
            )
    return problems


def lag_violations(received: Sequence[ReceivedTick], max_lag_ms: int) -> list[str]:
    return [
        f"{row.tick.sym} ts={row.tick.ts} received={row.received_ms} "
        f"lag={row.received_ms - row.tick.ts} ms"
        for row in received
        if abs(row.received_ms - row.tick.ts) >= max_lag_ms
    ]


def side_coverage(ticks: Iterable[Tick]) -> set[Side]:
    """The aggressor sides (B, S) that never appeared."""
    return {Side.B, Side.S} - {tick.side for tick in ticks}

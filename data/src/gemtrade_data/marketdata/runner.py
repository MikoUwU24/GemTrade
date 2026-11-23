import asyncio
import contextlib
from collections.abc import Callable, Sequence
from pathlib import Path

from gemtrade_data.contracts._generated import Tick
from gemtrade_data.marketdata.binance import run_trade_stream
from gemtrade_data.marketdata.bus import TickBus
from gemtrade_data.marketdata.parquet_ticks import write_ticks_parquet

SECONDS_PER_MINUTE = 60


async def _stream_for(
    symbols: Sequence[str], on_tick: Callable[[Tick], None], seconds: float | None
) -> None:
    # Deadline is enforced by the event loop, so no wall-clock reads are needed here.
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(run_trade_stream(symbols, on_tick), timeout=seconds)


def run_live(bus: TickBus, symbols: Sequence[str], seconds: float | None) -> int:
    """Publish Binance trades to the bus until `seconds` elapse (or forever); returns tick count."""
    published = 0

    def publish(tick: Tick) -> None:
        nonlocal published
        bus.publish_tick(tick)
        published += 1

    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(_stream_for(symbols, publish, seconds))
    return published


def run_record(symbols: Sequence[str], minutes: float, out: Path) -> int:
    """Record Binance trades for `minutes` into a Parquet file; returns tick count."""
    ticks: list[Tick] = []
    try:
        with contextlib.suppress(KeyboardInterrupt):
            asyncio.run(_stream_for(symbols, ticks.append, minutes * SECONDS_PER_MINUTE))
    finally:
        # Persist whatever was captured even if the run died, so a long capture is not lost.
        write_ticks_parquet(out, ticks)
    return len(ticks)

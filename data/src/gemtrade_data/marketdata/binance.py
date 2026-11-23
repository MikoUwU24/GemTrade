import asyncio
import json
import logging
import random
from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager
from decimal import Decimal
from typing import Any, cast

import websockets

from gemtrade_data.contracts._generated import Side, Tick
from gemtrade_data.marketdata.backoff import backoff_delays

logger = logging.getLogger(__name__)

PRICE_SCALE = 8
STREAM_URL = "wss://stream.binance.com:9443/stream"

Connect = Callable[[str], AbstractAsyncContextManager[Any]]
Sleep = Callable[[float], Awaitable[None]]


def to_scaled(value: object, scale: int) -> int:
    # Decimal keeps "98765.43210000" exact; float would corrupt the low digits.
    return int(Decimal(str(value)).scaleb(scale))


def unwrap_message(message: Mapping[str, object]) -> Mapping[str, object]:
    """Combined-stream frames wrap the trade under `data`; raw-stream frames do not."""
    data = message.get("data")
    return cast(Mapping[str, object], data) if isinstance(data, Mapping) else message


def binance_trade_to_tick(msg: Mapping[str, object]) -> Tick:
    # `m` = buyer is the maker, so the aggressor sold.
    side = Side.S if msg["m"] else Side.B
    return Tick(
        v=1,
        src="binance",
        sym=f"BINANCE:{msg['s']}",
        ts=cast(int, msg["T"]),
        px=to_scaled(msg["p"], PRICE_SCALE),
        vol=to_scaled(msg["q"], PRICE_SCALE),
        side=side,
        seq=cast(int, msg["t"]),
    )


def stream_url(symbols: Sequence[str]) -> str:
    streams = "/".join(f"{symbol.lower()}@trade" for symbol in symbols)
    return f"{STREAM_URL}?streams={streams}"


async def run_trade_stream(
    symbols: Sequence[str],
    on_tick: Callable[[Tick], None],
    *,
    connect: Connect = websockets.connect,
    sleep: Sleep = asyncio.sleep,
    rng: random.Random | None = None,
) -> None:
    """Forward Binance trades to `on_tick` forever, reconnecting with backoff on any drop.

    Errors from `on_tick` (e.g. a full bus) are deliberately not caught: they must stop the run.
    """
    url = stream_url(symbols)
    delays = backoff_delays(rng=rng)
    while True:
        try:
            async with connect(url) as socket:
                async for raw in socket:
                    delays = backoff_delays(rng=rng)
                    on_tick(binance_trade_to_tick(unwrap_message(json.loads(raw))))
        except (OSError, websockets.WebSocketException) as exc:
            delay = next(delays)
            logger.warning("binance stream dropped (%r); reconnecting in %.1fs", exc, delay)
            await sleep(delay)

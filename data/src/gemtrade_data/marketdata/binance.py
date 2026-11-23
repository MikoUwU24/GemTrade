import asyncio
import json
import logging
import random
from collections.abc import AsyncGenerator, Awaitable, Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager
from typing import Any, cast

import websockets

from gemtrade_data.contracts._generated import Side, Tick
from gemtrade_data.marketdata.backoff import backoff_delays
from gemtrade_data.marketdata.scaling import to_scaled

logger = logging.getLogger(__name__)

PRICE_SCALE = 8
STREAM_URL = "wss://stream.binance.com:9443/stream"

Connect = Callable[[str], AbstractAsyncContextManager[Any]]
Sleep = Callable[[float], Awaitable[None]]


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


async def _frames(url: str, connect: Connect) -> AsyncGenerator[str]:
    async with connect(url) as socket:
        async for raw in socket:
            yield raw


def _parse_frame(raw: str) -> Tick | None:
    try:
        message = json.loads(raw)
        if not isinstance(message, Mapping):
            raise TypeError(f"expected a JSON object, got {type(message).__name__}")
        return binance_trade_to_tick(unwrap_message(message))
    except (ValueError, KeyError, ArithmeticError, TypeError) as exc:
        logger.warning("skipping malformed binance frame (%r): %.200s", exc, raw)
        return None


async def run_trade_stream(
    symbols: Sequence[str],
    on_tick: Callable[[Tick], None],
    *,
    connect: Connect = websockets.connect,
    sleep: Sleep = asyncio.sleep,
    rng: random.Random | None = None,
    on_disconnect: Callable[[], None] | None = None,
) -> None:
    """Forward Binance trades to `on_tick` forever, reconnecting with backoff on any drop.

    Only connect/receive failures trigger a reconnect. Errors from `on_tick` (e.g. a full bus)
    are deliberately not caught: they must stop the run. `on_disconnect` fires each time the
    connection is lost, before the backoff sleep.
    """
    url = stream_url(symbols)
    source = rng or random.Random()
    delays = backoff_delays(rng=source)
    while True:
        frames = _frames(url, connect)
        try:
            while True:
                try:
                    raw = await anext(frames)
                except StopAsyncIteration:
                    break
                except (OSError, websockets.WebSocketException) as exc:
                    logger.warning("binance stream dropped (%r)", exc)
                    break
                delays = backoff_delays(rng=source)
                tick = _parse_frame(raw)
                if tick is not None:
                    on_tick(tick)
        finally:
            await frames.aclose()
        if on_disconnect is not None:
            on_disconnect()
        await sleep(next(delays))

import asyncio
import contextlib
import datetime
import os

import pytest

from gemtrade_data.adapters.dnse_source import build_dnse_client
from gemtrade_data.config import Settings
from gemtrade_data.contracts._generated import SessionEvent, Tick
from gemtrade_data.marketdata.clock import LiveClock
from gemtrade_data.realtime.dnse_stream import build_dnse_stream_source
from gemtrade_data.realtime.dnse_trades import DnseTradeHistory
from gemtrade_data.realtime.reference_prices import InstrumentMeta
from gemtrade_data.realtime.sources import DISCONNECTED, SourceItem

LISTEN_SECONDS = float(os.environ.get("DNSE_LIVE_SECONDS", "60"))
INSTRUMENTS = {
    "FPT": InstrumentMeta("FPT", "stock", "HOSE", 0),
    "HPG": InstrumentMeta("HPG", "stock", "HOSE", 0),
    "VNINDEX": InstrumentMeta("VNINDEX", "index", "INDEX", 2),
    "VN30": InstrumentMeta("VN30", "index", "INDEX", 2),
}

pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(not os.environ.get("DNSE_API_KEY"), reason="DNSE_API_KEY not set"),
]


def test_live_stream_authenticates_and_stays_connected() -> None:
    """Asserts the handshake only: outside trading hours the stream carries no data."""
    settings = Settings.from_env({"DATABASE_URL": "postgres://unused", **os.environ})
    source = build_dnse_stream_source(
        settings,
        list(INSTRUMENTS),
        instruments=INSTRUMENTS,
        history=DnseTradeHistory(build_dnse_client(settings)),
        clock=LiveClock(),
    )
    items: list[SourceItem] = []

    async def listen() -> None:
        stream = source.stream()
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(LISTEN_SECONDS):
                async for item in stream:
                    items.append(item)
        await stream.aclose()  # type: ignore[attr-defined]

    asyncio.run(listen())
    ticks = [item for item in items if isinstance(item, Tick)]
    sessions = [item for item in items if isinstance(item, SessionEvent)]
    print(
        f"{datetime.datetime.now(datetime.UTC):%H:%M:%S}Z ticks={len(ticks)} "
        f"sessions={len(sessions)} skipped={source.skipped} sample={ticks[:3]}"
    )
    assert source.authenticated_connections >= 1
    assert DISCONNECTED not in items

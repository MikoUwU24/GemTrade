import asyncio
import contextlib
import datetime
import os

import pytest
import redis

from gemtrade_data.adapters.dnse_source import build_dnse_client
from gemtrade_data.config import Settings
from gemtrade_data.contracts._generated import Phase, SessionEvent, Tick
from gemtrade_data.marketdata.bus import TickBus
from gemtrade_data.marketdata.clock import LiveClock
from gemtrade_data.realtime.dnse_sessions import DnseSessionSnapshot
from gemtrade_data.realtime.dnse_stream import build_dnse_stream_source
from gemtrade_data.realtime.dnse_trades import DnseTradeHistory
from gemtrade_data.realtime.failover import FailoverController
from gemtrade_data.realtime.ingestor import run_ingestor
from gemtrade_data.realtime.reference_prices import InstrumentMeta
from gemtrade_data.realtime.session_hours import always_in_session
from gemtrade_data.realtime.sources import DISCONNECTED, SourceItem

# ATO/ATC are call auctions (no matched trades until the single match), BREAK is lunch: only
# continuous matching reliably produces FPT trades inside a 60 s window.
TRADING_PHASE = Phase.CONT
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


def _hose_phase(settings: Settings) -> SessionEvent:
    snapshot = DnseSessionSnapshot(build_dnse_client(settings), clock=LiveClock())
    hose = [event for event in snapshot.current_sessions() if event.market == "HOSE"]
    # No HOSE phase means session seeding is broken (endpoint, shape or mapping): fail loudly.
    assert hose, "DNSE /market/trading-session gave no HOSE phase; session seeding is broken"
    return hose[0]


@pytest.mark.redis
def test_live_stream_delivers_mapped_fpt_ticks_into_md_ticks(valkey: redis.Redis) -> None:
    """Catches wrong `T` discriminators or field names: those would only show up as skips."""
    settings = Settings.from_env({"DATABASE_URL": "postgres://unused", **os.environ})
    hose = _hose_phase(settings)
    detail = f"HOSE phase {hose.phase.value} (event ts {hose.ts})"
    if hose.phase is not TRADING_PHASE:
        pytest.skip(f"tick assertions need continuous matching (CONT); now {detail}")
    clock = LiveClock()
    source = build_dnse_stream_source(
        settings,
        list(INSTRUMENTS),
        instruments=INSTRUMENTS,
        history=DnseTradeHistory(build_dnse_client(settings)),
        clock=clock,
    )

    async def ingest() -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(
                run_ingestor(
                    [source],
                    FailoverController(source.name, None),
                    TickBus(valkey),
                    clock,
                    session=always_in_session,
                ),
                timeout=LISTEN_SECONDS,
            )

    asyncio.run(ingest())
    entries = valkey.xrange("md:ticks")
    fpt = [fields for _id, fields in entries if fields["sym"] == "FPT"]
    print(f"md:ticks={len(entries)} fpt={len(fpt)} skipped={source.skipped} sample={fpt[:3]}")
    assert fpt, f"no FPT tick in {LISTEN_SECONDS:.0f}s of an open session ({detail})"
    suspicious = [k for k in source.skipped if k.startswith(("unhandled_type", "bad_"))]
    assert suspicious == [], f"mapping skipped stream data: {source.skipped}"

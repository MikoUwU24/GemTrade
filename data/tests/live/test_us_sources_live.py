"""Owner-only live checks for the US sources (Alpaca SIP/IEX and Yahoo), F-31, P9.0.

Run with the keys exported (never from CI, never by the agent):
`uv --project data run pytest -m live data/tests/live/test_us_sources_live.py -s`.
Alpaca tests skip without `ALPACA_API_KEY` / `ALPACA_API_SECRET`; Yahoo tests need no key.
The stream and delay checks also skip outside the US regular session (see `live_checks`).
"""

import asyncio
import os
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock

import httpx
import pytest
import websockets
from live_checks import us_session_skip_reason

from gemtrade_data.international.alpaca_client import (
    AlpacaBar,
    AlpacaClient,
    parse_bar,
    parse_utc,
)
from gemtrade_data.international.alpaca_stream import (
    ALPACA_IEX_STREAM_URL,
    AlpacaIexStream,
    _decode_frames,
)
from gemtrade_data.international.seed import load_us_universe_csv
from gemtrade_data.international.symbols import from_alpaca, to_alpaca, to_yahoo
from gemtrade_data.international.yahoo_client import YahooClient

pytestmark = pytest.mark.live

HTTP_TIMEOUT_S = 30.0
STREAM_SYMBOLS = ("AAPL.US", "MSFT.US")
STREAM_HANDSHAKE_S = 15.0
STREAM_WAIT_S = 180.0
STREAM_BAR_FIELDS = frozenset("TSohlcvt")
STREAM_TRADE_FIELDS = frozenset("TSpst")
STREAM_BAR_MAX_AGE = timedelta(minutes=5)
REST_SYMBOL_COUNT = 100
REST_MIN_SYMBOLS_WITH_BARS = 95
REST_WINDOW_DAYS = 10
SIP_DELAY_MARGIN = timedelta(minutes=16)
SIP_MAX_LAG = timedelta(minutes=45)
BAR_15M = timedelta(minutes=15)
FACTOR_SYMBOLS = ("AAPL.US", "MSFT.US", "NVDA.US", "AMZN.US", "GOOGL.US")
FACTOR_RANGE = (5.0, 200.0)
FX_BOUNDS = {"EURUSD=X": (0.8, 1.6), "GBPUSD=X": (1.0, 2.0), "JPY=X": (80.0, 250.0)}
FX_MAX_AGE = timedelta(days=4)
GSPC_BOUNDS = (1_000.0, 20_000.0)


@dataclass(frozen=True)
class AlpacaKeys:
    key_id: str
    secret: str


@pytest.fixture
def alpaca_keys() -> AlpacaKeys:
    key_id = os.environ.get("ALPACA_API_KEY")
    secret = os.environ.get("ALPACA_API_SECRET")
    if not key_id or not secret:
        pytest.skip("ALPACA_API_KEY / ALPACA_API_SECRET not set")
    return AlpacaKeys(key_id, secret)


@pytest.fixture
def require_us_session() -> None:
    reason = us_session_skip_reason(datetime.now(UTC))
    if reason is not None:
        pytest.skip(reason)


class CountingTransport:
    """Counts REST responses so the test can observe that pagination really happened."""

    def __init__(self) -> None:
        self.responses = 0

    async def record(self, _response: httpx.Response) -> None:
        self.responses += 1


def _rest(keys: AlpacaKeys, counter: CountingTransport) -> tuple[httpx.AsyncClient, AlpacaClient]:
    http = httpx.AsyncClient(timeout=HTTP_TIMEOUT_S, event_hooks={"response": [counter.record]})
    return http, AlpacaClient(http, keys.key_id, keys.secret)


async def _fetch_bars(
    keys: AlpacaKeys,
    symbols: Sequence[str],
    timeframe: str,
    start: datetime,
    end: datetime,
    feed: str,
) -> tuple[dict[str, list[AlpacaBar]], int]:
    counter = CountingTransport()
    http, client = _rest(keys, counter)
    async with http:
        bars = await client.bars(symbols, timeframe, start, end, feed=feed)
    return bars, counter.responses


def _sip_end(now: datetime) -> datetime:
    # The free plan refuses SIP data newer than 15 minutes.
    return now - SIP_DELAY_MARGIN


async def _listen_for_first_bar(keys: AlpacaKeys) -> tuple[list[dict[str, object]], list[object]]:
    stream = AlpacaIexStream(
        keys.key_id,
        keys.secret,
        symbols=STREAM_SYMBOLS,
        rest_client=MagicMock(),
        store=MagicMock(),
        freshness=MagicMock(),
        valkey=MagicMock(),
    )
    bars: list[dict[str, object]] = []
    others: list[object] = []
    async with websockets.connect(ALPACA_IEX_STREAM_URL) as socket:
        # A bad key raises the stream auth error here, failing the test with a clear cause.
        # Own timeout so a stuck handshake is not reported as "no bar within 180 s".
        try:
            async with asyncio.timeout(STREAM_HANDSHAKE_S):
                await stream._authenticate(socket)
                await stream._subscribe(socket)
        except TimeoutError as exc:
            raise AssertionError(
                f"Alpaca IEX handshake got no answer within {STREAM_HANDSHAKE_S:.0f}s"
            ) from exc
        async with asyncio.timeout(STREAM_WAIT_S):
            while not bars:
                for frame in _decode_frames(await socket.recv()):
                    if frame.get("T") == "b":
                        bars.append(dict(frame))
                    else:
                        others.append(dict(frame))
    return bars, others


@pytest.mark.usefixtures("require_us_session")
def test_alpaca_stream_authenticates_subscribes_and_delivers_a_bar(
    alpaca_keys: AlpacaKeys,
) -> None:
    """Proves the unverified stream fixtures: handshake, subscription ack and the `b`/`t` fields."""
    try:
        bars, others = asyncio.run(_listen_for_first_bar(alpaca_keys))
    except TimeoutError:
        pytest.fail(f"no bar for {STREAM_SYMBOLS} within {STREAM_WAIT_S:.0f}s in the session")
    wanted = sorted(to_alpaca(sym) for sym in STREAM_SYMBOLS)
    acks = [
        frame for frame in others if isinstance(frame, dict) and frame.get("T") == "subscription"
    ]
    print(f"first bar={bars[0]} control/trade frames before it={len(others)}")
    assert acks, f"no subscription ack before the first bar; frames: {others}"
    for ack in acks:
        assert set(wanted) <= set(ack.get("bars", [])), f"bars subscription missing {wanted}: {ack}"
    bar = bars[0]
    assert bar.keys() >= STREAM_BAR_FIELDS, (
        f"bar lacks fields {STREAM_BAR_FIELDS - bar.keys()}: {bar}"
    )
    assert from_alpaca(str(bar["S"])) in STREAM_SYMBOLS
    parsed = parse_bar(bar)
    assert (
        parsed.low
        <= min(parsed.open, parsed.close)
        <= max(parsed.open, parsed.close)
        <= parsed.high
    )
    assert parsed.volume > 0
    assert parsed.ts.second == 0, "a 1m bar timestamp must be the minute start"
    assert datetime.now(UTC) - parsed.ts < STREAM_BAR_MAX_AGE
    trades = [frame for frame in others if isinstance(frame, dict) and frame.get("T") == "t"]
    for trade in trades:
        assert trade.keys() >= STREAM_TRADE_FIELDS, f"trade lacks fields: {trade}"
        parse_utc(trade["t"])


def test_alpaca_rest_sip_15min_for_100_symbols_in_one_call_with_pagination(
    alpaca_keys: AlpacaKeys,
) -> None:
    symbols = [row.symbol for row in load_us_universe_csv()][:REST_SYMBOL_COUNT]
    assert len(symbols) == REST_SYMBOL_COUNT
    end = _sip_end(datetime.now(UTC))
    start = end - timedelta(days=REST_WINDOW_DAYS)
    bars, responses = asyncio.run(_fetch_bars(alpaca_keys, symbols, "15Min", start, end, "sip"))
    with_bars = [sym for sym in symbols if bars.get(sym)]
    print(f"symbols with bars={len(with_bars)}/{len(symbols)} responses={responses}")
    assert responses >= 2, "100 symbols x 10 days of 15Min bars must exceed one 10,000-bar page"
    assert len(with_bars) >= REST_MIN_SYMBOLS_WITH_BARS
    for sym in with_bars:
        stamps = [bar.ts for bar in bars[sym]]
        assert stamps == sorted(set(stamps)), f"{sym} bars are unordered or duplicated"
        assert all(bar.low <= bar.high and bar.volume >= 0 for bar in bars[sym])


def test_alpaca_dotted_symbol_round_trips_through_rest(alpaca_keys: AlpacaKeys) -> None:
    end = _sip_end(datetime.now(UTC))
    bars, _ = asyncio.run(
        _fetch_bars(alpaca_keys, ["BRK.B.US"], "1Day", end - timedelta(days=10), end, "sip")
    )
    assert bars["BRK.B.US"], "Alpaca returned no BRK.B bars for the dotted mapping"
    assert to_yahoo("BRK.B.US") == "BRK-B"


def test_iex_factor_for_five_symbols_for_the_previous_day(alpaca_keys: AlpacaKeys) -> None:
    """Factor = SIP daily volume / sum of IEX 1Min volume, the BR-185 input."""
    end = _sip_end(datetime.now(UTC))
    daily, _ = asyncio.run(
        _fetch_bars(alpaca_keys, FACTOR_SYMBOLS, "1Day", end - timedelta(days=10), end, "sip")
    )
    day_start = max(bar.ts for sym in FACTOR_SYMBOLS for bar in daily[sym][-1:])
    if day_start.date() >= datetime.now(UTC).date():
        day_start = max(bar.ts for sym in FACTOR_SYMBOLS for bar in daily[sym][-2:-1])
    iex, _ = asyncio.run(
        _fetch_bars(
            alpaca_keys, FACTOR_SYMBOLS, "1Min", day_start, day_start + timedelta(days=1), "iex"
        )
    )
    factors: dict[str, float] = {}
    for sym in FACTOR_SYMBOLS:
        sip_volume = next(bar.volume for bar in daily[sym] if bar.ts == day_start)
        iex_volume = sum(bar.volume for bar in iex[sym])
        assert iex_volume > 0, f"{sym} has no IEX minute volume on {day_start:%Y-%m-%d}"
        factors[sym] = sip_volume / iex_volume
    print(f"IEX factor on {day_start:%Y-%m-%d}: {factors}")
    low, high = FACTOR_RANGE
    assert all(low <= value <= high for value in factors.values()), factors


@pytest.mark.usefixtures("require_us_session")
def test_latest_sip_15min_bar_delay_against_now(alpaca_keys: AlpacaKeys) -> None:
    now = datetime.now(UTC)
    end = _sip_end(now)
    bars, _ = asyncio.run(
        _fetch_bars(alpaca_keys, STREAM_SYMBOLS, "15Min", end - timedelta(days=3), end, "sip")
    )
    latest = max(bar.ts for sym in STREAM_SYMBOLS for bar in bars[sym])
    lag = now - (latest + BAR_15M)
    print(f"latest 15Min SIP bar starts {latest:%H:%M}Z, closes {lag} before now")
    assert timedelta(0) <= lag <= SIP_MAX_LAG, f"latest SIP bar is {lag} behind now"


@pytest.mark.parametrize("symbol", sorted(FX_BOUNDS))
def test_yahoo_fx_pair_has_fresh_15m_closes(symbol: str) -> None:
    low, high = FX_BOUNDS[symbol]
    with YahooClient() as client:
        chart = client.chart(symbol, interval="15m", range_str="5d")
    last = chart.last_non_null_close()
    assert last is not None, f"{symbol} returned no close"
    print(f"{symbol} granularity={chart.data_granularity} last={last.close} at {last.ts}")
    assert chart.data_granularity == "15m"
    assert low <= float(last.close) <= high
    assert datetime.now(UTC) - last.ts <= FX_MAX_AGE


def test_yahoo_sp500_index_daily_closes_and_symbol_mapping() -> None:
    assert to_yahoo("GSPC.US") == "^GSPC"
    with YahooClient() as client:
        chart = client.chart("^GSPC", interval="1d", range_str="5d")
        brk = client.chart(to_yahoo("BRK.B.US"), interval="1d", range_str="5d")
    last = chart.last_non_null_close()
    assert last is not None, "^GSPC returned no close"
    print(f"^GSPC currency={chart.currency} tz={chart.exchange_timezone} last={last.close}")
    assert GSPC_BOUNDS[0] <= float(last.close) <= GSPC_BOUNDS[1]
    assert chart.exchange_timezone == "America/New_York"
    assert brk.last_non_null_close() is not None, "Yahoo has no BRK-B for the dash mapping"

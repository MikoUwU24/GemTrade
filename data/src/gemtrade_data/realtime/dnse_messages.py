"""DNSE market-data payloads -> GemTrade `Tick` / `SessionEvent`.

Every field mapping lives here so the 2026-11-25 live check has one place to correct. Shapes
come from the DNSE SDK models and the 2026-11-23 REST trade history (same fields as the
`tick_extra` channel); see docs/superpowers/notes/p2-dnse-stream.md. Entries marked
"pending live" have not been seen on the stream yet.
"""

import datetime
from collections import Counter
from collections.abc import Iterable, Mapping
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Protocol

from gemtrade_data.adapters.dnse_source import INDEX_SYMBOLS, PRICE_UNIT, VOLUME_UNIT
from gemtrade_data.contracts._generated import Phase, SessionEvent, Side, Tick
from gemtrade_data.domain import InstrumentKind
from gemtrade_data.marketdata.clock import VIETNAM_TZ
from gemtrade_data.realtime.session_hours import DERIVATIVES_MARKET

Event = Tick | SessionEvent

DEFAULT_SRC = "dnse"
MS_PER_SECOND = 1000
NANOS_PER_MS = 1_000_000
EPOCH_MS_THRESHOLD = 10**12
REST_TIME_FORMAT = "%Y-%m-%d %H:%M:%S.%f"
EPOCH = datetime.datetime(1970, 1, 1, tzinfo=datetime.UTC)
ONE_MS = datetime.timedelta(milliseconds=1)

TRADE_TYPES = frozenset({"t", "te"})
INDEX_TYPE = "mi"
SESSION_TYPE = "s"
CONTROL_ACTIONS = frozenset(
    {"welcome", "auth_success", "subscribed", "unsubscribed", "ping", "pong", "connection_expired",
     "error"}
)  # fmt: skip

# `side` is BUY/SELL/UNSPECIFIED over REST and in the enum docs; the SDK model types it as an int
# (protobuf enum order 0/1/2 assumed, pending live).
SIDES: dict[object, Side] = {
    "BUY": Side.B,
    "SELL": Side.S,
    "UNSPECIFIED": Side.U,
    1: Side.B,
    2: Side.S,
    0: Side.U,
}

# `session.{tscProdGrpId}.G1` group -> SessionEvent.market. Futures get their own market: their
# hours differ from HNX stocks (ATO 08:45, ATC 14:30-14:45), although `instruments` lists them
# under HNX.
SESSION_MARKETS: dict[str, str] = {
    "STO": "HOSE",
    "STX": "HNX",
    "UPX": "UPCOM",
    "FIO": DERIVATIVES_MARKET,
}

# eventId -> phase (DNSE enum docs). All pending live: the stream `session` channel has not been
# observed with data. Events not listed (AD1 order entry, AD2 periodic match, AX1 board open,
# CC1/CD1/CD3 PCA for halted symbols) carry no phase change for GemTrade and are skipped.
SESSION_PHASES: dict[str, Phase] = {
    "AA1": Phase.ATO,  # ATO auction starts
    "AB1": Phase.CONT,  # continuous matching starts
    "BB1": Phase.CONT,  # continuous matching starts (normal securities)
    "AW8": Phase.BREAK,  # lunch break
    "AW9": Phase.CONT,  # resume after lunch
    "BC1": Phase.ATC,  # ATC auction starts
    "AC2": Phase.CLOSED,  # ATC match done: the matching day is over (put-through/PLO follow)
    "AB2": Phase.CLOSED,  # board end
}

# tradingSessionId enum, used when a REST snapshot's eventId is not in SESSION_PHASES.
TRADING_SESSION_PHASES: dict[str, Phase] = {
    "10": Phase.ATO,
    "40": Phase.CONT,
    "30": Phase.ATC,
    "99": Phase.CLOSED,
}

# DNSE index name -> our instruments.symbol.
INDEX_NAMES: dict[str, str] = {dnse: ours for ours, dnse in INDEX_SYMBOLS.items()}


class PricedInstrument(Protocol):
    @property
    def kind(self) -> str: ...

    @property
    def price_scale(self) -> int: ...


Instruments = Mapping[str, PricedInstrument]


class UnmappableMessageError(ValueError):
    """A payload GemTrade does not turn into an event; `reason` is the counter key."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def map_dnse_message(
    raw: object, instruments: Instruments, *, src: str = DEFAULT_SRC, received_ms: int | None = None
) -> list[Event]:
    """Map one decoded stream message; raises `UnmappableMessageError` for anything it skips."""
    if not isinstance(raw, Mapping):
        raise UnmappableMessageError("not_an_object")
    if raw.get("action") in CONTROL_ACTIONS:
        raise UnmappableMessageError("control")
    message_type = raw.get("T")
    if message_type in TRADE_TYPES:
        return [map_trade_row(raw, instruments, src=src)]
    if message_type == INDEX_TYPE:
        return [_index_tick(raw, instruments, src)]
    if message_type == SESSION_TYPE:
        return [_session_event(raw, received_ms)]
    raise UnmappableMessageError(f"unhandled_type:{message_type}")


def dnse_message_to_events(
    raw: object, instruments: Instruments, *, src: str = DEFAULT_SRC, received_ms: int | None = None
) -> list[Event]:
    """Like `map_dnse_message`, but a skipped message is just an empty list."""
    try:
        return map_dnse_message(raw, instruments, src=src, received_ms=received_ms)
    except UnmappableMessageError:
        return []


def map_trade_row(raw: Mapping[str, object], instruments: Instruments, *, src: str) -> Tick:
    """A `tick`/`tick_extra` message or a REST `/price/{symbol}/trades` row -> Tick.

    `seq` is `totalVolumeTraded` in DNSE units: DNSE exposes no trade id, and the cumulative
    volume is unique per (symbol, day) and identical over the stream and REST.
    """
    symbol = raw.get("symbol")
    meta = instruments.get(symbol) if isinstance(symbol, str) else None
    if meta is None or not isinstance(symbol, str):
        raise UnmappableMessageError("unknown_symbol")
    quantity = _whole_number(raw.get("matchQtty"), "bad_quantity")
    cumulative = _whole_number(raw.get("totalVolumeTraded"), "bad_cumulative_volume")
    if quantity <= 0:
        raise UnmappableMessageError("bad_quantity")
    return Tick(
        v=1,
        src=src,
        sym=symbol,
        ts=parse_dnse_time(raw.get("time")),
        px=_scaled_price(raw.get("matchPrice"), meta),
        vol=quantity * _unit(VOLUME_UNIT, meta.kind),
        side=SIDES.get(_hashable(raw.get("side")), Side.U),
        seq=cumulative,
    )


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


def _index_tick(raw: Mapping[str, object], instruments: Instruments, src: str) -> Tick:
    """`market_index` snapshot -> Tick on the index instrument (processor publishes it on `idx:`).

    `vol` is 0 here: the snapshot only has the cumulative volume (kept in `seq`); the stateful
    `DnseFeedState` turns consecutive snapshots into per-tick deltas.
    """
    name = raw.get("indexName")
    symbol = INDEX_NAMES.get(name) if isinstance(name, str) else None
    meta = instruments.get(symbol) if symbol else None
    if meta is None or symbol is None:
        raise UnmappableMessageError("unknown_symbol")
    time_value = raw.get("transactTime", raw.get("transactionTime"))
    return Tick(
        v=1,
        src=src,
        sym=symbol,
        ts=parse_dnse_time(time_value),
        px=_scaled_price(raw.get("valueIndexes"), meta),
        vol=0,
        side=Side.U,
        seq=_whole_number(raw.get("totalVolumeTraded"), "bad_cumulative_volume"),
    )


def _session_event(raw: Mapping[str, object], received_ms: int | None) -> SessionEvent:
    group = raw.get("tscProdGrpId")
    market = SESSION_MARKETS.get(group) if isinstance(group, str) else None
    if market is None:
        raise UnmappableMessageError("unknown_session_group")
    event_id = raw.get("eventId")
    phase = SESSION_PHASES.get(event_id) if isinstance(event_id, str) else None
    if phase is None:
        raise UnmappableMessageError("ignored_session_event")
    time_value = raw.get("sendingTime", raw.get("time"))
    if time_value is None and received_ms is not None:
        ts = received_ms
    else:
        ts = parse_dnse_time(time_value)
    return SessionEvent(v=1, kind="session", market=market, phase=phase, ts=ts)


def session_from_snapshot(raw: object, *, today: datetime.date) -> SessionEvent | None:
    """REST `/market/trading-session` (latest event of one group) -> the current phase.

    DNSE sends no session snapshot on subscribe, so this seeds the phase after a (re)start.
    A latest event from an earlier day means today's session has not opened: CLOSED.
    """
    if not isinstance(raw, Mapping):
        return None
    group = raw.get("tscProdGrpId")
    market = SESSION_MARKETS.get(group) if isinstance(group, str) else None
    if market is None:
        return None
    try:
        ts = parse_dnse_time(raw.get("time", raw.get("sendingTime")))
    except UnmappableMessageError:
        return None
    event_id = raw.get("eventId")
    phase = SESSION_PHASES.get(event_id) if isinstance(event_id, str) else None
    if phase is None:
        phase = TRADING_SESSION_PHASES.get(str(raw.get("tradingSessionId")))
    if _vn_date(ts) < today:
        phase = Phase.CLOSED
    if phase is None:
        return None
    return SessionEvent(v=1, kind="session", market=market, phase=phase, ts=ts)


def _scaled_price(value: object, meta: PricedInstrument) -> int:
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        raise UnmappableMessageError("bad_price")
    try:
        price = Decimal(str(value)) * _unit(PRICE_UNIT, meta.kind) * Decimal(10) ** meta.price_scale
    except InvalidOperation:
        raise UnmappableMessageError("bad_price") from None
    if not price.is_finite() or price < 0:
        raise UnmappableMessageError("bad_price")
    return int(price.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def _unit(units: Mapping[InstrumentKind, int], kind: str) -> int:
    unit = next((value for known, value in units.items() if known == kind), None)
    if unit is None:
        raise UnmappableMessageError("unknown_kind")
    return unit


def _whole_number(value: object, reason: str) -> int:
    if isinstance(value, bool):
        raise UnmappableMessageError(reason)
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if not isinstance(value, int) or value < 0:
        raise UnmappableMessageError(reason)
    return value


def _hashable(value: object) -> object:
    return value if isinstance(value, str | int) else None


def _vn_date(ts_ms: int) -> datetime.date:
    return datetime.datetime.fromtimestamp(ts_ms / MS_PER_SECOND, VIETNAM_TZ).date()


class _SeenTrades:
    """`(symbol, seq)` already emitted, per VN trading date (cumulative volume restarts daily)."""

    def __init__(self) -> None:
        self._day: datetime.date | None = None
        self._seen: dict[str, set[int]] = {}

    def is_new(self, tick: Tick) -> bool:
        day = _vn_date(tick.ts)
        if self._day is None or day > self._day:
            self._day = day
            self._seen = {}
        elif day < self._day:
            return False
        seqs = self._seen.setdefault(tick.sym, set())
        if tick.seq in seqs:
            return False
        if tick.seq is not None:
            seqs.add(tick.seq)
        return True


class DnseFeedState:
    """Per-source state around the pure mapping: skip counters, trade dedupe, index deltas.

    Shared by the live connections and the REST backfill of one source so a trade seen on both
    is emitted once (dedupe key `(symbol, totalVolumeTraded)`).
    """

    def __init__(self, instruments: Instruments, *, src: str = DEFAULT_SRC) -> None:
        self._instruments = instruments
        self._src = src
        self._skipped: Counter[str] = Counter()
        self._seen = _SeenTrades()
        self._index_totals: dict[str, int] = {}
        self._last_trade_ms: dict[str, int] = {}
        self.duplicates = 0

    @property
    def skipped(self) -> dict[str, int]:
        return dict(self._skipped)

    def record_skip(self, reason: str) -> None:
        """For payloads rejected before mapping (e.g. a frame that does not decode)."""
        self._skipped[reason] += 1

    def last_trade_ms(self, symbol: str) -> int | None:
        return self._last_trade_ms.get(symbol)

    def accept_message(self, raw: object, *, received_ms: int) -> list[Event]:
        try:
            events = map_dnse_message(
                raw, self._instruments, src=self._src, received_ms=received_ms
            )
        except UnmappableMessageError as skip:
            self._skipped[skip.reason] += 1
            return []
        message_type = raw.get("T") if isinstance(raw, Mapping) else None
        accepted: list[Event] = []
        for event in events:
            if isinstance(event, SessionEvent):
                accepted.append(event)
            elif message_type == INDEX_TYPE:
                accepted.append(self._with_index_delta(event))
            elif self._is_new_trade(event):
                accepted.append(event)
        return accepted

    def accept_trade_rows(self, rows: Iterable[object]) -> list[Tick]:
        """REST trade rows -> new ticks in exchange order (time, then cumulative volume)."""
        mapped: list[Tick] = []
        for row in rows:
            if not isinstance(row, Mapping):
                self._skipped["not_an_object"] += 1
                continue
            try:
                mapped.append(map_trade_row(row, self._instruments, src=self._src))
            except UnmappableMessageError as skip:
                self._skipped[skip.reason] += 1
        mapped.sort(key=lambda tick: (tick.ts, tick.seq or 0))
        return [tick for tick in mapped if self._is_new_trade(tick)]

    def _is_new_trade(self, tick: Tick) -> bool:
        if not self._seen.is_new(tick):
            self.duplicates += 1
            return False
        previous = self._last_trade_ms.get(tick.sym, 0)
        self._last_trade_ms[tick.sym] = max(previous, tick.ts)
        return True

    def _with_index_delta(self, tick: Tick) -> Tick:
        total = tick.seq or 0
        previous = self._index_totals.get(tick.sym)
        self._index_totals[tick.sym] = total
        # First snapshot after start (or a daily reset) has no baseline: count nothing rather
        # than the whole day's volume again after a restart.
        delta = total - previous if previous is not None and total >= previous else 0
        return tick.model_copy(update={"vol": delta})

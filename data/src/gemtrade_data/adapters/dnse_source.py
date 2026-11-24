from collections.abc import Mapping, Sequence
from datetime import date, datetime, time
from decimal import Decimal
from zoneinfo import ZoneInfo

from gemtrade_data.adapters.base import RawRecord
from gemtrade_data.adapters.dnse_client import DnseClient, DnseClientConfig
from gemtrade_data.adapters.prices import PRICE_SCALE, to_int_price
from gemtrade_data.adapters.windows import date_windows
from gemtrade_data.config import Settings
from gemtrade_data.domain import DailyBar, Exchange, InstrumentInfo, InstrumentKind

SOURCE_NAME = "dnse_lightspeed"
OHLC_PATH = "/price/ohlc"
INSTRUMENTS_PATH = "/market/instruments"
WINDOW_DAYS = 365
PAGE_LIMIT = 500
MAX_INSTRUMENT_PAGES = 50
MAX_REQUESTS_PER_WINDOW = 20
VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
BAR_KEYS = ("t", "o", "h", "l", "c", "v")
MARKET_EXCHANGES: dict[str, Exchange] = {"STO": "HOSE", "STX": "HNX", "UPX": "UPCOM"}
GROUP_KINDS: dict[str, InstrumentKind] = {"ST": "stock", "EF": "etf"}
INDEX_SYMBOLS = {
    "VNINDEX": "VNINDEX",
    "VN30": "VN30",
    "HNXINDEX": "HNX",
    "UPCOMINDEX": "UPCOM",
}
# DNSE quotes stocks in thousands of VND; indices are already in points.
PRICE_UNIT: dict[InstrumentKind, int] = {
    "stock": 1000,
    "etf": 1000,
    "cw": 1000,
    "future": 1,
    "index": 1,
}
# Trade quantities (`matchQtty`, `totalVolumeTraded`) count lots of 10 shares for stocks, ETFs
# and CW, and single contracts for futures (2026-11-23 trades vs daily OHLC `v`).
VOLUME_UNIT: dict[InstrumentKind, int] = {
    "stock": 10,
    "etf": 10,
    "cw": 10,
    "future": 1,
    "index": 1,
}


def _epoch(day: date, at: time) -> int:
    return int(datetime.combine(day, at, tzinfo=VN_TZ).timestamp())


def _column(payload: Mapping[str, object], key: str, symbol: str) -> list[object]:
    column = payload.get(key)
    if not isinstance(column, list):
        raise ValueError(
            f"DNSE OHLC for {symbol} has no '{key}' array; "
            "the response shape changed, check DNSE_API_VERSION"
        )
    return column


def _epoch_seconds(value: object, symbol: str) -> int:
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    raise ValueError(
        f"DNSE OHLC for {symbol} has a non-integer bar time {value!r}; "
        "the response shape changed, check DNSE_API_VERSION"
    )


def _to_bars(payload: Mapping[str, object], symbol: str) -> list[tuple[int, RawRecord]]:
    if not any(key in payload for key in BAR_KEYS):
        return []
    columns = {key: _column(payload, key, symbol) for key in BAR_KEYS}
    if len({len(column) for column in columns.values()}) > 1:
        lengths = {key: len(column) for key, column in columns.items()}
        raise ValueError(
            f"DNSE OHLC for {symbol} has arrays of unequal length {lengths}; "
            "refusing to misalign bars, retry later or report to DNSE"
        )
    bars: list[tuple[int, RawRecord]] = []
    for values in zip(*columns.values(), strict=True):
        record: RawRecord = dict(zip(BAR_KEYS, values, strict=True))
        epoch = _epoch_seconds(record["t"], symbol)
        bars.append((epoch, {**record, "t": epoch}))
    return bars


def _next_time(payload: Mapping[str, object]) -> int:
    value = payload.get("nextTime", 0)
    return value if isinstance(value, int) else 0


class DnseSource:
    name = SOURCE_NAME

    def __init__(self, client: DnseClient) -> None:
        self._client = client

    def list_instruments(self) -> list[InstrumentInfo]:
        by_symbol: dict[str, InstrumentInfo] = {}
        for market_id, exchange in MARKET_EXCHANGES.items():
            for group_id, kind in GROUP_KINDS.items():
                for item in self._instrument_pages(market_id, group_id):
                    info = self._to_instrument(item, exchange, kind)
                    if info is not None:
                        by_symbol.setdefault(info.symbol, info)
        for symbol in INDEX_SYMBOLS:
            by_symbol.setdefault(
                symbol,
                InstrumentInfo(
                    symbol=symbol,
                    exchange="INDEX",
                    name=symbol,
                    kind="index",
                    price_scale=PRICE_SCALE["index"],
                ),
            )
        return list(by_symbol.values())

    def fetch_daily(self, symbol: str, start: date, end: date) -> list[RawRecord]:
        by_day: dict[date, tuple[int, RawRecord]] = {}
        for window_start, window_end in date_windows(start, end, WINDOW_DAYS):
            window_from = _epoch(window_start, time.min)
            window_to = _epoch(window_end, time(23, 59, 59))
            for epoch, bar in self._window_bars(symbol, window_from, window_to):
                # Key by VN date: DNSE has stamped the same session at 00:00 and 07:00 local time.
                by_day.setdefault(datetime.fromtimestamp(epoch, VN_TZ).date(), (epoch, bar))
        return [bar for _, bar in sorted(by_day.values(), key=lambda item: item[0])]

    def parse_daily(
        self, symbol: str, kind: InstrumentKind, records: Sequence[RawRecord]
    ) -> list[DailyBar]:
        return [self._to_daily_bar(symbol, kind, record) for record in records]

    def _window_bars(
        self, symbol: str, window_from: int, window_to: int
    ) -> list[tuple[int, RawRecord]]:
        dnse_symbol = INDEX_SYMBOLS.get(symbol, symbol)
        security_type = "INDEX" if symbol in INDEX_SYMBOLS else "STOCK"
        bars: list[tuple[int, RawRecord]] = []
        cursor = window_from
        for _ in range(MAX_REQUESTS_PER_WINDOW):
            payload = self._client.get(
                OHLC_PATH,
                {
                    "symbol": dnse_symbol,
                    "type": security_type,
                    "resolution": "1D",
                    "from": cursor,
                    "to": window_to,
                },
            )
            bars.extend(
                (epoch, bar)
                for epoch, bar in _to_bars(payload, symbol)
                if window_from <= epoch <= window_to
            )
            following = _next_time(payload)
            if not cursor < following <= window_to:
                return bars
            cursor = following
        raise ValueError(
            f"DNSE OHLC for {symbol} still reported nextTime after "
            f"{MAX_REQUESTS_PER_WINDOW} requests; stopping to avoid a loop, retry later"
        )

    def _instrument_pages(self, market_id: str, group_id: str) -> list[Mapping[str, object]]:
        items: list[Mapping[str, object]] = []
        for page in range(1, MAX_INSTRUMENT_PAGES + 1):
            payload = self._client.get(
                INSTRUMENTS_PATH,
                {
                    "marketId": market_id,
                    "securityGroupId": group_id,
                    "limit": PAGE_LIMIT,
                    "page": page,
                },
            )
            data = payload.get("data")
            batch = [row for row in data if isinstance(row, dict)] if isinstance(data, list) else []
            items.extend(batch)
            if not batch or self._is_last_page(payload, len(items), len(batch)):
                return items
        raise ValueError(
            f"DNSE instruments {market_id}/{group_id} exceeded {MAX_INSTRUMENT_PAGES} pages; "
            "stopping to avoid a loop, check the response 'total'"
        )

    @staticmethod
    def _is_last_page(payload: Mapping[str, object], collected: int, batch_size: int) -> bool:
        total = payload.get("total")
        if isinstance(total, int):
            return collected >= total
        return batch_size < PAGE_LIMIT

    @staticmethod
    def _to_instrument(
        item: Mapping[str, object], exchange: Exchange, kind: InstrumentKind
    ) -> InstrumentInfo | None:
        symbol = item.get("symbol")
        if not isinstance(symbol, str):
            return None
        name = item.get("name") or item.get("shortName")
        return InstrumentInfo(
            symbol=symbol,
            exchange=exchange,
            name=name if isinstance(name, str) else None,
            kind=kind,
            price_scale=PRICE_SCALE[kind],
        )

    @staticmethod
    def _to_daily_bar(symbol: str, kind: InstrumentKind, record: RawRecord) -> DailyBar:
        def price(field: str) -> int:
            return to_int_price(str(Decimal(str(record[field])) * PRICE_UNIT[kind]), kind)

        trading_day = datetime.fromtimestamp(int(str(record["t"])), VN_TZ).date()
        return DailyBar(
            symbol=symbol,
            date=trading_day,
            open=price("o"),
            high=price("h"),
            low=price("l"),
            close=price("c"),
            volume=int(Decimal(str(record["v"]))),
            source=SOURCE_NAME,
        )


def dnse_credentials(settings: Settings) -> tuple[str, str]:
    if not settings.dnse_api_key or not settings.dnse_api_secret:
        raise ValueError(
            "DNSE_API_KEY and DNSE_API_SECRET must both be set; "
            "add them to infra/.env (DNSE LightSpeed API credentials) and retry"
        )
    return settings.dnse_api_key, settings.dnse_api_secret


def build_dnse_client(settings: Settings) -> DnseClient:
    api_key, api_secret = dnse_credentials(settings)
    config = DnseClientConfig(
        base_url=settings.dnse_base_url,
        api_key=api_key,
        api_secret=api_secret,
        date_header=settings.dnse_date_header,
        api_version=settings.dnse_api_version,
    )
    return DnseClient(config)


def build_dnse_source(settings: Settings) -> DnseSource:
    return DnseSource(build_dnse_client(settings))

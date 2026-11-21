from collections.abc import Iterator, Mapping, Sequence
from datetime import date, timedelta
from decimal import Decimal

from gemtrade_data.adapters.base import RawRecord
from gemtrade_data.adapters.prices import PRICE_SCALE, parse_vn_date, to_int_price
from gemtrade_data.adapters.ssi_client import SsiFcDataClient
from gemtrade_data.config import Settings
from gemtrade_data.domain import DailyBar, Exchange, InstrumentInfo, InstrumentKind

SOURCE_NAME = "ssi_fcdata"
DAILY_OHLC_PATH = "/api/v2/Market/DailyOhlc"
SECURITIES_PATH = "/api/v2/Market/SecuritiesDetails"
WINDOW_DAYS = 365
LISTED_MARKETS: tuple[Exchange, ...] = ("HOSE", "HNX", "UPCOM")
INDEX_SYMBOLS = {
    "VNINDEX": "VNIndex",
    "VN30": "VN30",
    "HNXINDEX": "HNXIndex",
    "UPCOMINDEX": "UpcomIndex",
}
KIND_BY_SEC_TYPE: dict[str, InstrumentKind] = {"ST": "stock", "S": "stock", "EF": "etf"}
REPEATED_KEYS = ("RepeatedInfo", "repeatedinfoList")


def _format_date(value: date) -> str:
    return value.strftime("%d/%m/%Y")


def _date_windows(start: date, end: date) -> Iterator[tuple[date, date]]:
    window_start = start
    while window_start <= end:
        window_end = min(window_start + timedelta(days=WINDOW_DAYS - 1), end)
        yield window_start, window_end
        window_start = window_end + timedelta(days=1)


def _nested_securities(page_item: Mapping[str, object]) -> list[Mapping[str, object]]:
    for key in REPEATED_KEYS:
        nested = page_item.get(key)
        if isinstance(nested, list):
            return nested
    return []


class SsiSource:
    name = SOURCE_NAME

    def __init__(self, client: SsiFcDataClient) -> None:
        self._client = client

    def list_instruments(self) -> list[InstrumentInfo]:
        by_symbol: dict[str, InstrumentInfo] = {}
        for market in LISTED_MARKETS:
            pages = self._client.get_all_pages(SECURITIES_PATH, {"market": market})
            for page_item in pages:
                for security in _nested_securities(page_item):
                    info = self._to_instrument(security, market)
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
        ssi_symbol = INDEX_SYMBOLS.get(symbol, symbol)
        records: list[RawRecord] = []
        for window_start, window_end in _date_windows(start, end):
            records.extend(
                self._client.get_all_pages(
                    DAILY_OHLC_PATH,
                    {
                        "symbol": ssi_symbol,
                        "fromDate": _format_date(window_start),
                        "toDate": _format_date(window_end),
                        "ascending": "true",
                    },
                )
            )
        return records

    def parse_daily(
        self, symbol: str, kind: InstrumentKind, records: Sequence[RawRecord]
    ) -> list[DailyBar]:
        return [self._to_bar(symbol, kind, record) for record in records]

    @staticmethod
    def _to_instrument(security: Mapping[str, object], market: Exchange) -> InstrumentInfo | None:
        kind = KIND_BY_SEC_TYPE.get(str(security.get("SecType")))
        symbol = security.get("Symbol")
        if kind is None or not isinstance(symbol, str):
            return None
        name = security.get("SymbolName")
        return InstrumentInfo(
            symbol=symbol,
            exchange=market,
            name=name if isinstance(name, str) else None,
            kind=kind,
            price_scale=PRICE_SCALE[kind],
        )

    @staticmethod
    def _to_bar(symbol: str, kind: InstrumentKind, record: RawRecord) -> DailyBar:
        def price(field: str) -> int:
            return to_int_price(str(record[field]), kind)

        return DailyBar(
            symbol=symbol,
            date=parse_vn_date(str(record["TradingDate"])),
            open=price("Open"),
            high=price("High"),
            low=price("Low"),
            close=price("Close"),
            volume=int(Decimal(str(record["Volume"]))),
            source=SOURCE_NAME,
        )


def build_ssi_source(settings: Settings) -> SsiSource:
    if not settings.ssi_consumer_id or not settings.ssi_consumer_secret:
        raise ValueError(
            "SSI_CONSUMER_ID and SSI_CONSUMER_SECRET must both be set; "
            "add them to infra/.env (SSI FastConnect Data credentials) and retry"
        )
    return SsiSource(
        SsiFcDataClient(
            settings.ssi_base_url, settings.ssi_consumer_id, settings.ssi_consumer_secret
        )
    )

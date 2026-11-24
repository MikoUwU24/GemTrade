from collections.abc import Mapping
from dataclasses import dataclass
from typing import Protocol

from gemtrade_data.adapters.dnse_client import DnseClient, DnseClientConfig
from gemtrade_data.adapters.dnse_source import INSTRUMENTS_PATH, MARKET_EXCHANGES
from gemtrade_data.config import Settings
from gemtrade_data.domain import Exchange

PAGE_LIMIT = 500
MAX_PAGES = 20
VN30_FUTURES_PREFIX = "41I1"
FUTURES_EXCHANGE: Exchange = "HNX"
VN30_INDEX_NAME = "VN30"


@dataclass(frozen=True, slots=True)
class CatalogEntry:
    symbol: str
    exchange: Exchange
    name: str | None


class DerivativesCatalogSource(Protocol):
    def covered_warrants(self) -> list[CatalogEntry]: ...

    def vn30_futures(self) -> list[CatalogEntry]: ...

    def vn30_constituents(self) -> list[str]: ...


class DnseCatalog:
    """Covered warrants, VN30 futures and VN30 constituents from DNSE `/market/instruments`."""

    def __init__(self, client: DnseClient) -> None:
        self._client = client

    def covered_warrants(self) -> list[CatalogEntry]:
        rows = self._rows({"securityGroupId": "EW"})
        return [
            entry
            for row in rows
            if (entry := _entry(row, MARKET_EXCHANGES.get(str(row.get("marketId")), "HOSE")))
        ]

    def vn30_futures(self) -> list[CatalogEntry]:
        # VN100 futures (41I2...) are out of scope.
        rows = self._rows({"securityGroupId": "FU"})
        entries = (_entry(row, FUTURES_EXCHANGE) for row in rows)
        return [e for e in entries if e and e.symbol.startswith(VN30_FUTURES_PREFIX)]

    def vn30_constituents(self) -> list[str]:
        rows = self._rows({"indexName": VN30_INDEX_NAME})
        return sorted(str(row["symbol"]) for row in rows if isinstance(row.get("symbol"), str))

    def _rows(self, filters: Mapping[str, str]) -> list[Mapping[str, object]]:
        rows: list[Mapping[str, object]] = []
        for page in range(1, MAX_PAGES + 1):
            payload = self._client.get(
                INSTRUMENTS_PATH, {**filters, "limit": PAGE_LIMIT, "page": page}
            )
            data = payload.get("data")
            batch = [row for row in data if isinstance(row, dict)] if isinstance(data, list) else []
            rows.extend(batch)
            total = payload.get("total")
            finished = rows and len(rows) >= total if isinstance(total, int) else False
            if not batch or finished or len(batch) < PAGE_LIMIT:
                return rows
        raise ValueError(
            f"DNSE instruments {dict(filters)} exceeded {MAX_PAGES} pages; "
            "stopping to avoid a loop, check the response 'total'"
        )


def _entry(row: Mapping[str, object], exchange: Exchange) -> CatalogEntry | None:
    symbol = row.get("symbol")
    if not isinstance(symbol, str):
        return None
    name = row.get("name") or row.get("shortName")
    return CatalogEntry(symbol, exchange, name if isinstance(name, str) else None)


def build_dnse_catalog(settings: Settings) -> DnseCatalog:
    if not settings.dnse_api_key or not settings.dnse_api_secret:
        raise ValueError(
            "DNSE_API_KEY and DNSE_API_SECRET must both be set; "
            "add them to infra/.env (DNSE LightSpeed API credentials) and retry"
        )
    return DnseCatalog(
        DnseClient(
            DnseClientConfig(
                base_url=settings.dnse_base_url,
                api_key=settings.dnse_api_key,
                api_secret=settings.dnse_api_secret,
                date_header=settings.dnse_date_header,
                api_version=settings.dnse_api_version,
            )
        )
    )

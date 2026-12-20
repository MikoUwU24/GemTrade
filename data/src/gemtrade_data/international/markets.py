"""International market table, mirrored from `packages/contracts/src/markets.ts` (D1, D3).

`notional_minor_units` mirrors `notionalMinorUnits` in `@gemtrade/trading-core`; both run against
`packages/trading-core/fixtures/international/notional.json` (RFE10).
"""

from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import Literal

Rounding = Literal["up", "down"]


@dataclass(frozen=True, slots=True)
class MarketInfo:
    market: str
    currency: str
    time_zone: str
    suffix: str
    exchanges: tuple[str, ...]
    calendar_code: str
    universe_group: str
    benchmark_symbol: str
    benchmark_yahoo: str
    price_scale: int
    price_divisor: int


INTERNATIONAL_MARKETS: Mapping[str, MarketInfo] = MappingProxyType(
    {
        "us": MarketInfo(
            "us", "USD", "America/New_York", "US", ("NYSE", "NASDAQ"), "XNYS",
            "US_UNIVERSE", "GSPC.US", "^GSPC", 2, 1,
        ),
        "xetra": MarketInfo(
            "xetra", "EUR", "Europe/Berlin", "DE", ("XETRA",), "XETR",
            "XETRA_UNIVERSE", "GDAXI.DE", "^GDAXI", 2, 1,
        ),
        "lse": MarketInfo(
            "lse", "GBP", "Europe/London", "L", ("LSE",), "XLON",
            "LSE_UNIVERSE", "FTSE.L", "^FTSE", 2, 100,
        ),
        "paris": MarketInfo(
            "paris", "EUR", "Europe/Paris", "PA", ("EPA",), "XPAR",
            "PARIS_UNIVERSE", "FCHI.PA", "^FCHI", 2, 1,
        ),
        "tse": MarketInfo(
            "tse", "JPY", "Asia/Tokyo", "T", ("TSE",), "XTKS",
            "TSE_UNIVERSE", "N225.T", "^N225", 1, 10,
        ),
    }
)  # fmt: skip

# Markets whose symbols the news of a region can tag (BR-161), mirrored from MARKET_REGIONS.
NEWS_REGION_MARKETS: Mapping[str, tuple[str, ...]] = MappingProxyType(
    {"us": ("us",), "eu": ("xetra", "lse", "paris"), "jp": ("tse",)}
)

EU_JP_MARKETS: tuple[str, ...] = ("xetra", "lse", "paris", "tse")

_SUFFIX_TO_MARKET: Mapping[str, str] = {
    info.suffix: info.market for info in INTERNATIONAL_MARKETS.values()
}


@dataclass(frozen=True, slots=True)
class QuoteUnits:
    """Currency a symbol trades in, price units per minor unit, and Yahoo's name for it."""

    currency: str
    price_divisor: int
    yahoo_currency: str


PENCE_CURRENCY = "GBp"

# LSE lines that trade in another currency than pence (mirrors QUOTE_CURRENCY_BY_SYMBOL in
# packages/contracts/src/markets.ts); their prices are cents of that currency.
_QUOTE_CURRENCY_BY_SYMBOL: Mapping[str, str] = MappingProxyType(
    {"CPG.L": "USD", "IHG.L": "USD", "MTLN.L": "EUR"}
)


def quote_units(symbol: str) -> QuoteUnits:
    """Currency and price unit of an international symbol (BR-172)."""
    clean = symbol.strip().upper()
    override = _QUOTE_CURRENCY_BY_SYMBOL.get(clean)
    if override is not None:
        return QuoteUnits(override, 1, override)
    info = market_info(market_of_symbol(clean))
    yahoo_currency = PENCE_CURRENCY if info.market == "lse" else info.currency
    return QuoteUnits(info.currency, info.price_divisor, yahoo_currency)


def notional_minor_units(quantity: int, price: int, divisor: int, rounding: Rounding) -> int:
    """quantity x price in the wallet's minor unit; buy costs round up, sell proceeds round down."""
    if divisor <= 0:
        raise ValueError(f"notional divisor must be a positive integer (got {divisor})")
    product = quantity * price
    if rounding == "up":
        return -(-product // divisor)
    return product // divisor


def market_of_symbol(symbol: str) -> str:
    """Market of an internal symbol from its last-dot suffix; "vn" when the suffix is unknown."""
    root, dot, suffix = symbol.strip().upper().rpartition(".")
    if not dot or not root:
        return "vn"
    return _SUFFIX_TO_MARKET.get(suffix, "vn")


def market_info(market: str) -> MarketInfo:
    info = INTERNATIONAL_MARKETS.get(market)
    if info is None:
        known = ", ".join(INTERNATIONAL_MARKETS)
        raise ValueError(f"unknown international market {market!r}; use one of: {known}")
    return info

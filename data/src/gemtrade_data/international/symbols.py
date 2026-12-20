"""Internal stock symbols carry a market suffix after the final dot (BR-170)."""

from gemtrade_data.international.markets import (
    EU_JP_MARKETS,
    INTERNATIONAL_MARKETS,
    market_of_symbol,
)

US_SUFFIX = ".US"
US_MARKET = "us"

_US_INDEX_TO_YAHOO: dict[str, str] = {"GSPC.US": "^GSPC"}
_YAHOO_TO_US_INDEX: dict[str, str] = {
    yahoo: internal for internal, yahoo in _US_INDEX_TO_YAHOO.items()
}


def is_us_symbol(symbol: str) -> bool:
    return symbol.upper().endswith(US_SUFFIX)


def _require_us_market(market: str) -> None:
    if market.lower() != US_MARKET:
        raise ValueError(f"unsupported market {market!r}; expected {US_MARKET!r}")


def _validate_root(root: str, raw: str) -> str:
    if not root or any(ch.isspace() for ch in root):
        raise ValueError(f"invalid US symbol {raw!r}: empty or contains whitespace")
    if root.startswith(".") or root.endswith(".") or ".." in root:
        raise ValueError(f"invalid US symbol {raw!r}: malformed dot separator")
    return root


def _extract_us_root(symbol: str) -> str:
    clean = symbol.strip().upper()
    if not clean.endswith(US_SUFFIX):
        raise ValueError(f"expected a {US_SUFFIX} symbol, got {symbol!r}")
    return _validate_root(clean.removesuffix(US_SUFFIX), symbol)


def to_alpaca(symbol: str) -> str:
    """Map an internal `.US` symbol to Alpaca format (`BRK.B.US` -> `BRK.B`)."""
    return _extract_us_root(symbol)


def to_yahoo(symbol: str) -> str:
    """Map an internal `.US` symbol to Yahoo (`BRK.B.US` -> `BRK-B`, `GSPC.US` -> `^GSPC`)."""
    root = _extract_us_root(symbol)
    canonical = f"{root}{US_SUFFIX}"
    if canonical in _US_INDEX_TO_YAHOO:
        return _US_INDEX_TO_YAHOO[canonical]
    return root.replace(".", "-")


def from_alpaca(symbol: str, market: str = US_MARKET) -> str:
    """Map an Alpaca symbol to internal `.US` format (`BRK.B` -> `BRK.B.US`)."""
    _require_us_market(market)
    clean = symbol.strip().upper()
    if clean.endswith(US_SUFFIX) or "-" in clean or clean.startswith("^"):
        raise ValueError(f"invalid Alpaca US symbol {symbol!r}")
    return f"{_validate_root(clean, symbol)}{US_SUFFIX}"


def from_yahoo(symbol: str, market: str = US_MARKET) -> str:
    """Map a Yahoo US symbol to internal `.US` (`BRK-B` -> `BRK.B.US`, `^GSPC` -> `GSPC.US`)."""
    _require_us_market(market)
    clean = symbol.strip().upper()
    if clean in _YAHOO_TO_US_INDEX:
        return _YAHOO_TO_US_INDEX[clean]
    if clean.startswith("^"):
        raise ValueError(f"unsupported Yahoo index symbol {symbol!r}")
    if "." in clean:
        raise ValueError(f"unexpected exchange suffix in US Yahoo symbol {symbol!r}")
    root = _validate_root(clean.replace("-", "."), symbol)
    return f"{root}{US_SUFFIX}"


# Yahoo carries some Euronext lines only under another city of the same order book.
_STOCK_TO_YAHOO: dict[str, str] = {"MT.PA": "MT.AS"}


def _eu_jp_vendor_maps() -> tuple[dict[str, str], dict[str, str]]:
    to_vendor = {
        INTERNATIONAL_MARKETS[m].benchmark_symbol: INTERNATIONAL_MARKETS[m].benchmark_yahoo
        for m in EU_JP_MARKETS
    } | _STOCK_TO_YAHOO
    return to_vendor, {vendor: internal for internal, vendor in to_vendor.items()}


def to_yahoo_eu_jp(symbol: str) -> str:
    """Internal EU/TSE symbol to Yahoo: stocks keep their name but for `_STOCK_TO_YAHOO`."""
    clean = symbol.strip().upper()
    if market_of_symbol(clean) not in EU_JP_MARKETS:
        raise ValueError(f"expected an XETRA, LSE, Paris or TSE symbol, got {symbol!r}")
    to_vendor, _ = _eu_jp_vendor_maps()
    return to_vendor.get(clean, clean)


def from_yahoo_eu_jp(symbol: str, market: str) -> str:
    """Yahoo EU/TSE symbol to internal; the suffix must name `market` (`^N225` -> `N225.T`)."""
    if market not in EU_JP_MARKETS:
        raise ValueError(f"unsupported market {market!r}; expected one of {EU_JP_MARKETS}")
    clean = symbol.strip().upper()
    _, from_vendor = _eu_jp_vendor_maps()
    internal = from_vendor.get(clean, clean)
    if market_of_symbol(internal) != market:
        raise ValueError(f"Yahoo symbol {symbol!r} does not belong to market {market!r}")
    return internal

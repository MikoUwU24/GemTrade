"""Internal stock symbols carry a market suffix after the final dot (BR-170)."""

US_SUFFIX = ".US"


def is_us_symbol(symbol: str) -> bool:
    return symbol.upper().endswith(US_SUFFIX)

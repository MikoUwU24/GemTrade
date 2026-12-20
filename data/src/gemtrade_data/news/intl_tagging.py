"""Automatic symbol tags for international news (BR-161)."""

import re
from collections.abc import Iterable, Mapping

LEGAL_SUFFIXES = (
    "plc", "AG", "SE", "SA", "S.A.", "N.V.", "NV", "Inc.", "Inc", "Corp.", "Corp", "Corporation",
    "Co., Ltd.", "Co.", "Ltd.", "Ltd", "Holdings", "Group", "Company", "Companies",
)  # fmt: skip

EXCHANGE_SUFFIXES: Mapping[str, str] = {
    "NASDAQ": ".US", "NYSE": ".US",
    "LON": ".L", "LSE": ".L",
    "ETR": ".DE", "XETRA": ".DE",
    "EPA": ".PA",
    "TYO": ".T", "TSE": ".T",
}  # fmt: skip

_PARENTHESES = re.compile(r"\s*\([^)]*\)")
# Suffixes follow a space or comma, so "Visa" never loses its "SA".
_LEGAL_SUFFIX = re.compile(
    r"[\s,]+(?:" + "|".join(re.escape(suffix) for suffix in LEGAL_SUFFIXES) + r")$",
    re.IGNORECASE,
)
_EXCHANGE_TICKER = re.compile(
    rf"\b({'|'.join(EXCHANGE_SUFFIXES)}):\s?([A-Z0-9](?:[A-Z0-9.-]{{0,8}}[A-Z0-9])?)(?![A-Z0-9])"
)


def alias_of(name: str) -> str:
    """The name headlines use: no share class, legal suffix or ending punctuation."""
    alias = _PARENTHESES.sub("", name).strip()
    while True:
        shorter = _LEGAL_SUFFIX.sub("", alias).rstrip(" ,&")
        if not shorter or shorter == alias:
            return alias
        alias = shorter


def _alias_pattern(aliases: Iterable[str]) -> str:
    # Longest first, so "Siemens Energy" is not read as "Siemens". Lookarounds instead of \b: an
    # alias may start or end with a character that is not a word character ("E.ON", "Yahoo!").
    ordered = sorted(aliases, key=lambda alias: (-len(alias), alias))
    return rf"(?<!\w)(?:{'|'.join(re.escape(alias) for alias in ordered)})(?!\w)"


def tag_international(
    text: str, *, aliases: Mapping[str, frozenset[str]], known: frozenset[str]
) -> list[str]:
    """Symbols of `known` named in `text` by alias or as "EXCHANGE: TICKER", sorted and unique.

    `aliases` has lower-case keys. One alias can name several symbols: Airbus trades in both
    Frankfurt and Paris.
    """
    found = {
        f"{match.group(2)}{EXCHANGE_SUFFIXES[match.group(1)]}"
        for match in _EXCHANGE_TICKER.finditer(text)
    }
    if aliases:
        for match in re.finditer(_alias_pattern(aliases), text, re.IGNORECASE):
            found |= aliases.get(match.group().lower(), frozenset())
    return sorted(found & known)

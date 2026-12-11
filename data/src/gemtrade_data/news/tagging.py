"""Automatic symbol tags for VN news (BR-153; S12 R5)."""

import re

# A 3-character uppercase token that does not touch another letter or digit. The boundary class
# covers Vietnamese letters so "ĐFPT" or "FPTS" never yield "FPT".
_TICKER = re.compile(r"(?<![0-9A-Za-zÀ-ỹĐđ])([A-Z0-9]{3})(?![0-9A-Za-zÀ-ỹĐđ])")


def tag_symbols(text: str, *, known: frozenset[str], excluded: frozenset[str]) -> list[str]:
    """Symbols of `known` mentioned in `text`, minus `excluded` words, sorted and unique."""
    found = {match.group(1) for match in _TICKER.finditer(text)}
    return sorted((found & known) - excluded)

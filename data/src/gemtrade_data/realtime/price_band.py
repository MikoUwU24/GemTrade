PERCENT = 100

# Flat S4 bands (shared-interfaces ruling); P3 replaces them with market rule sets.
_BAND_PCT_BY_KIND = {"cw": 7, "future": 7}
_BAND_PCT_BY_EXCHANGE = {"HOSE": 7, "HNX": 10, "UPCOM": 15}
_UNBOUNDED_KINDS = frozenset({"index", "crypto"})


def _band_pct(kind: str, exchange: str) -> int | None:
    if kind in _UNBOUNDED_KINDS:
        return None
    if kind in _BAND_PCT_BY_KIND:
        return _BAND_PCT_BY_KIND[kind]
    if exchange in _BAND_PCT_BY_EXCHANGE:
        return _BAND_PCT_BY_EXCHANGE[exchange]
    raise ValueError(
        f"no price band for kind={kind!r} exchange={exchange!r}; "
        "fix the instruments row or add the market to price_band"
    )


def price_band(ref: int, kind: str, exchange: str) -> tuple[int, int]:
    """(ceil, floor) around `ref`, without tick-size rounding: both round toward `ref`.

    Indices and crypto have no limits, and a missing reference (0) has none either: (0, 0).
    """
    pct = _band_pct(kind, exchange)
    if pct is None or ref == 0:
        return (0, 0)
    ceil = ref * (PERCENT + pct) // PERCENT
    floor = -(-ref * (PERCENT - pct) // PERCENT)
    return (ceil, floor)

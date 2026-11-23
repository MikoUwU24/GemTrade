from decimal import Decimal


def to_scaled(value: object, scale: int) -> int:
    """Convert a decimal string to an integer of 10**-scale units, exactly.

    Decimal keeps "98765.43210000" exact where float would corrupt the low digits. Values that
    cannot be represented without truncation are rejected rather than silently rounded.
    """
    number = Decimal(str(value))
    scaled = number.scaleb(scale) if number.is_finite() else None
    if scaled is None or scaled != scaled.to_integral_value():
        raise ValueError(f"cannot scale {value!r} to {scale} decimals exactly")
    return int(scaled)

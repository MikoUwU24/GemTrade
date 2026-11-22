from collections.abc import Iterator
from datetime import date, timedelta


def date_windows(start: date, end: date, days: int) -> Iterator[tuple[date, date]]:
    """Split [start, end] into consecutive inclusive windows of at most `days` days."""
    window_start = start
    while window_start <= end:
        window_end = min(window_start + timedelta(days=days - 1), end)
        yield window_start, window_end
        window_start = window_end + timedelta(days=1)

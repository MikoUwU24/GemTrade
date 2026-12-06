"""Pure alert firing policy (BR-63): modes and cooldown enforcement."""

from __future__ import annotations

from datetime import date

from gemtrade_data.alerts.model import AlertState

MS_PER_SECOND = 1_000


def may_fire(
    state: AlertState,
    *,
    bar_ts_ms: int,
    now_ms: int,
    trading_date: date,
) -> bool:
    """Return True iff the alert's status, cooldown, and firing mode permit firing."""
    if state.status != "active":
        return False

    if state.last_fired_at_ms is not None:
        elapsed_ms = now_ms - state.last_fired_at_ms
        if elapsed_ms < state.cooldown_sec * MS_PER_SECOND:
            return False

    match state.mode:
        case "once":
            return True
        case "every_bar":
            return state.last_fired_bar_ts_ms != bar_ts_ms
        case "once_per_day":
            return state.last_fired_trading_date != trading_date
        case _:
            raise ValueError(f"Unknown alert mode: {state.mode!r}")

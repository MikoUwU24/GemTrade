import logging
from datetime import date, timedelta
from typing import Any

import psycopg

from gemtrade_data.db.job_runs import JobOutcome

logger = logging.getLogger(__name__)

LOOKBACK_DAYS = 30
DEFAULT_TICK = 100
MISSING_THRESHOLD_SESSIONS = 2


def _load_tick_size(conn: psycopg.Connection, exchange: str, ex_date: date, price: int) -> int:
    row = conn.execute(
        """
        SELECT params->'ticks'
        FROM market_rule_sets
        WHERE scope = %s AND effective_from <= %s
        ORDER BY effective_from DESC
        LIMIT 1
        """,
        (exchange, ex_date),
    ).fetchone()
    if row is None or not isinstance(row[0], list):
        return DEFAULT_TICK
    tick = DEFAULT_TICK
    best_min = -1
    for entry in row[0]:
        if isinstance(entry, dict):
            min_price = int(entry.get("minPrice", 0))
            if price >= min_price > best_min:
                best_min = min_price
                tick = int(entry.get("tick", DEFAULT_TICK))
    return tick


def _is_ratio_mismatch(
    kind: str,
    old_close: int,
    new_close: int,
    tick: int,
    cash_per_share: int | None,
    ratio_num: int | None,
    ratio_den: int | None,
) -> tuple[bool, int | None]:
    if kind == "cash_dividend" and cash_per_share is not None:
        expected = old_close - cash_per_share
        return (abs(new_close - expected) > tick, expected)
    if (
        kind in ("stock_dividend", "bonus_shares")
        and ratio_num is not None
        and ratio_den is not None
    ):
        denom = ratio_den + ratio_num
        mismatch = abs(new_close * denom - old_close * ratio_den) > tick * denom
        expected_int = (old_close * ratio_den + denom // 2) // denom
        return (mismatch, expected_int)
    return (False, None)


def postcheck_corporate_actions(conn: psycopg.Connection, *, today: date) -> JobOutcome:
    # Keyed on the ex-date, not applied_at: a cash dividend is applied on its payment date,
    # often after the 30-day window, so a wrong amount would only surface once paid (or never).
    since = today - timedelta(days=LOOKBACK_DAYS)
    actions = conn.execute(
        """
        SELECT ca.symbol, ca.kind, ca.ex_date, ca.cash_per_share,
               ca.ratio_numerator, ca.ratio_denominator, i.exchange
        FROM corporate_actions ca
        JOIN instruments i ON i.symbol = ca.symbol
        WHERE ca.status IN ('confirmed', 'manual', 'single_source')
          AND ca.ex_date >= %s
          AND ca.ex_date <= %s
        ORDER BY ca.ex_date, ca.symbol
        """,
        (since, today),
    ).fetchall()

    alerts: list[dict[str, Any]] = []
    for symbol, kind, ex_date, cash_per_share, ratio_num, ratio_den, exchange in actions:
        prev_row = conn.execute(
            """
            SELECT max(date)
            FROM trading_calendar
            WHERE is_trading_day = true AND date < %s
            """,
            (ex_date,),
        ).fetchone()
        ref_date = prev_row[0] if prev_row is not None else None
        adj_row = (
            conn.execute(
                """
                SELECT old_close, new_close
                FROM adjustment_events
                WHERE symbol = %s AND ref_date = %s
                """,
                (symbol, ref_date),
            ).fetchone()
            if ref_date is not None
            else None
        )

        if adj_row is None:
            sessions_row = conn.execute(
                """
                SELECT count(*)
                FROM trading_calendar
                WHERE is_trading_day = true AND date > %s AND date <= %s
                """,
                (ex_date, today),
            ).fetchone()
            sessions_after = int(sessions_row[0]) if sessions_row is not None else 0
            if sessions_after >= MISSING_THRESHOLD_SESSIONS:
                alert = {
                    "symbol": symbol,
                    "ex_date": ex_date.isoformat(),
                    "reason": "missing_adjustment",
                }
                alerts.append(alert)
                logger.warning("corporate_actions_postcheck alert: %s", alert)
            continue

        old_close, new_close = int(adj_row[0]), int(adj_row[1])
        tick = _load_tick_size(conn, exchange, ex_date, old_close)
        mismatch, expected = _is_ratio_mismatch(
            kind, old_close, new_close, tick, cash_per_share, ratio_num, ratio_den
        )
        if mismatch:
            alert = {
                "symbol": symbol,
                "ex_date": ex_date.isoformat(),
                "reason": "ratio_mismatch",
                "expected": expected,
                "actual": new_close,
            }
            alerts.append(alert)
            logger.warning("corporate_actions_postcheck alert: %s", alert)

    return JobOutcome(
        status="partial" if alerts else "success",
        rows=len(actions),
        detail={"checked": len(actions), "alerts": alerts},
    )

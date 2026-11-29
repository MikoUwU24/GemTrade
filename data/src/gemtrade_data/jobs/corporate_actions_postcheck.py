import logging
from datetime import date, timedelta
from typing import Any

import psycopg

from gemtrade_data.db.job_runs import JobOutcome

logger = logging.getLogger(__name__)

LOOKBACK_DAYS = 30
HOSE_LOW_THRESHOLD = 10_000
HOSE_MID_THRESHOLD = 50_000
TICK_10 = 10
TICK_50 = 50
TICK_100 = 100
MISSING_THRESHOLD_SESSIONS = 2


def _tick_size(exchange: str, price: int) -> int:
    if exchange != "HOSE":
        return TICK_100
    if price < HOSE_LOW_THRESHOLD:
        return TICK_10
    if price < HOSE_MID_THRESHOLD:
        return TICK_50
    return TICK_100


def _expected_new_close(
    kind: str,
    old_close: int,
    cash_per_share: int | None,
    ratio_num: int | None,
    ratio_den: int | None,
) -> float | None:
    if kind == "cash_dividend" and cash_per_share is not None:
        return float(old_close - cash_per_share)
    if (
        kind in ("stock_dividend", "bonus_shares")
        and ratio_num is not None
        and ratio_den is not None
    ):
        return old_close * ratio_den / (ratio_den + ratio_num)
    return None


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
        expected = _expected_new_close(kind, old_close, cash_per_share, ratio_num, ratio_den)
        if expected is None:
            continue
        tick = _tick_size(exchange, old_close)
        if abs(new_close - expected) > tick:
            alert = {
                "symbol": symbol,
                "ex_date": ex_date.isoformat(),
                "reason": "ratio_mismatch",
                "expected": round(expected, 2),
                "actual": new_close,
            }
            alerts.append(alert)
            logger.warning("corporate_actions_postcheck alert: %s", alert)

    return JobOutcome(
        status="partial" if alerts else "success",
        rows=len(actions),
        detail={"checked": len(actions), "alerts": alerts},
    )

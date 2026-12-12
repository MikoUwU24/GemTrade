import logging
from datetime import date, timedelta
from typing import Any

import psycopg

from gemtrade_data.db.job_runs import JobOutcome

logger = logging.getLogger(__name__)

LOOKBACK_DAYS = 30
MISSING_THRESHOLD_SESSIONS = 2


TICK_KINDS = ("stock", "etf")


def _select_tick(ladder: list[dict[str, Any]], price: int) -> int:
    eligible = [entry for entry in ladder if price >= int(entry["minPrice"])]
    if not eligible:
        raise LookupError(f"no tick band covers price {price} in {ladder!r}")
    return int(max(eligible, key=lambda entry: int(entry["minPrice"]))["tick"])


def _load_tick_size(
    conn: psycopg.Connection, instrument: tuple[str, str], ex_date: date, price: int
) -> int:
    """Tick of the exchange rule set in force on the ex-date session, for the instrument kind."""
    exchange, kind = instrument
    if kind not in TICK_KINDS:
        raise LookupError(f"post-check has no tick ladder for instrument kind {kind!r}")
    row = conn.execute(
        """
        SELECT params->'tickSizes'->%s
        FROM market_rule_sets
        WHERE scope = %s AND effective_from <= %s
        ORDER BY effective_from DESC
        LIMIT 1
        """,
        (kind, exchange, ex_date),
    ).fetchone()
    ladder = row[0] if row is not None else None
    if not isinstance(ladder, list) or not ladder:
        raise LookupError(
            f"market_rule_sets {exchange} effective on {ex_date} has no tickSizes.{kind}; "
            "seed the rule set before running the post-check"
        )
    return _select_tick(ladder, price)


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
               ca.ratio_numerator, ca.ratio_denominator, i.exchange, i.kind
        FROM corporate_actions ca
        JOIN instruments i ON i.symbol = ca.symbol
        WHERE i.market = 'vn'
          AND ca.status IN ('confirmed', 'manual', 'single_source')
          AND ca.ex_date >= %s
          AND ca.ex_date <= %s
        ORDER BY ca.ex_date, ca.symbol
        """,
        (since, today),
    ).fetchall()

    alerts: list[dict[str, Any]] = []
    for (
        symbol,
        kind,
        ex_date,
        cash_per_share,
        ratio_num,
        ratio_den,
        exchange,
        instrument_kind,
    ) in actions:
        prev_row = conn.execute(
            """
            SELECT max(date)
            FROM trading_calendar
            WHERE market = 'vn' AND is_trading_day = true AND date < %s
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
                WHERE market = 'vn' AND is_trading_day = true AND date > %s AND date <= %s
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
        tick = _load_tick_size(conn, (exchange, instrument_kind), ex_date, old_close)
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

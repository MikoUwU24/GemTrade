import logging
from collections.abc import Sequence
from datetime import date, timedelta
from typing import Any, Literal

import psycopg

from gemtrade_data.adapters.corporate_events import CorporateEventSource
from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.jobs.corporate_actions import (
    EQUITY_ISSUE_KINDS,
    Observation,
    reconcile_corporate_actions,
    upsert_observations,
)

logger = logging.getLogger(__name__)


def _list_equity_symbols(conn: psycopg.Connection) -> list[str]:
    rows = conn.execute(
        """
        SELECT symbol
        FROM instruments
        WHERE market = 'vn' AND status = 'listed' AND kind IN ('stock', 'etf')
        ORDER BY symbol
        """
    ).fetchall()
    return [row[0] for row in rows]


def _count_action_statuses(
    conn: psycopg.Connection, keys: Sequence[tuple[str, str, date]]
) -> tuple[int, int, int]:
    if not keys:
        return (0, 0, 0)
    confirmed = 0
    single_source = 0
    conflicts = 0
    seen: set[tuple[str, str, date]] = set()
    for symbol, kind, ex_date in keys:
        kind_class = "shares" if kind in EQUITY_ISSUE_KINDS else "cash"
        key = (symbol, kind_class, ex_date)
        if key in seen:
            continue
        seen.add(key)
        row = conn.execute(
            """
            SELECT status
            FROM corporate_actions
            WHERE symbol = %s AND kind_class = %s AND ex_date = %s
            """,
            key,
        ).fetchone()
        if row is None:
            continue
        if row[0] == "confirmed":
            confirmed += 1
        elif row[0] == "single_source":
            single_source += 1
        elif row[0] == "conflict":
            conflicts += 1
    return (confirmed, single_source, conflicts)


def _validate_observation(obs: Observation) -> str | None:
    if obs.record_date is not None and obs.record_date < obs.ex_date:
        return "invalid_record_date"
    if obs.payment_date is not None:
        if obs.kind != "cash_dividend":
            return "invalid_payment_date_kind"
        if obs.payment_date < obs.ex_date:
            return "invalid_payment_date"
    if obs.kind == "cash_dividend" and (obs.cash_per_share is None or obs.cash_per_share <= 0):
        return "invalid_cash_per_share"
    if obs.kind != "cash_dividend" and (
        obs.ratio_numerator is None
        or obs.ratio_denominator is None
        or obs.ratio_numerator <= 0
        or obs.ratio_denominator <= 0
    ):
        return "invalid_ratio"
    return None


def sync_corporate_actions(
    conn: psycopg.Connection,
    sources: Sequence[CorporateEventSource],
    *,
    today: date,
    lookback_days: int = 30,
    lookahead_days: int = 60,
) -> JobOutcome:
    symbols = _list_equity_symbols(conn)
    since = today - timedelta(days=lookback_days)
    until = today + timedelta(days=lookahead_days)
    symbol_set = set(symbols)

    observations: list[Observation] = []
    source_errors: list[dict[str, str]] = []
    validation_alerts: list[dict[str, str]] = []
    source_skipped: dict[str, int] = {}

    for source in sources:
        try:
            fetched = source.fetch(symbols, since)
        except Exception as exc:
            logger.warning("corporate_actions_sync source=%s failed: %s", source.name, exc)
            source_errors.append({"source": source.name, "error": str(exc)})
            continue
        source_skipped[source.name] = source.last_skipped
        for obs in fetched:
            if obs.symbol not in symbol_set or not (since <= obs.ex_date <= until):
                continue
            invalid_reason = _validate_observation(obs)
            if invalid_reason is not None:
                alert = {
                    "symbol": obs.symbol,
                    "ex_date": obs.ex_date.isoformat(),
                    "reason": invalid_reason,
                }
                logger.warning("corporate_actions_sync invalid observation: %s", alert)
                validation_alerts.append(alert)
                continue
            observations.append(obs)

    upserted = upsert_observations(conn, observations)
    keys = [(obs.symbol, obs.kind, obs.ex_date) for obs in observations]
    reconcile_outcome = reconcile_corporate_actions(conn, keys)
    raw_alerts = reconcile_outcome.detail.get("alerts")
    alerts: list[Any] = validation_alerts + (
        list(raw_alerts) if isinstance(raw_alerts, list) else []
    )
    for alert in raw_alerts if isinstance(raw_alerts, list) else []:
        logger.warning("corporate_actions_sync alert: %s", alert)

    confirmed, single_source, conflicts = _count_action_statuses(conn, keys)
    has_issues = bool(source_errors or alerts)
    status: Literal["success", "partial", "failed"]
    if source_errors and len(source_errors) == len(sources) and not observations:
        status = "failed"
    elif has_issues:
        status = "partial"
    else:
        status = "success"

    return JobOutcome(
        status=status,
        rows=upserted,
        detail={
            "observations": upserted,
            "actions_confirmed": confirmed,
            "actions_single_source": single_source,
            "conflicts": conflicts,
            "alerts": alerts,
            "source_errors": source_errors,
            "source_skipped": source_skipped,
        },
    )

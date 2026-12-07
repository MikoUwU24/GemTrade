"""Backtest queue worker (SKIP LOCKED, 120s timeout, 20-result retention, notifications)."""

from __future__ import annotations

import concurrent.futures
import datetime
import json
import logging
import os
import re
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass

import psycopg
import redis

from gemtrade_data.backtest.costs import DatedCostSchedule
from gemtrade_data.backtest.data import load_bars, load_benchmark
from gemtrade_data.backtest.engine import CostProvider, run_backtest
from gemtrade_data.backtest.signals import required_warmup_bars
from gemtrade_data.config import Settings
from gemtrade_data.contracts._generated import BacktestResult, BacktestSpec
from gemtrade_data.db.connection import connect
from gemtrade_data.jobs.alerts_daily import build_user_notifier

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT_SECONDS = 120.0
DEFAULT_POLL_INTERVAL_SECONDS = 2.0
BACKTEST_KEEP_RESULTS = 20
DEFAULT_VALKEY_URL = "redis://localhost:6380/0"
_MAX_ERROR_LENGTH = 200
_SENSITIVE_URL_RE = re.compile(r"[a-zA-Z][a-zA-Z0-9+.-]*://\S+")

_CLAIM_NEXT_RUN_SQL = """
UPDATE backtest_runs
SET status = 'running', started_at = now()
WHERE id = (
    SELECT id
    FROM backtest_runs
    WHERE status = 'queued'
    ORDER BY created_at ASC, id ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1
)
RETURNING id, user_id, spec, resolved_symbols, warnings
"""

_FEES_RULES_SQL = """
SELECT effective_from, params
FROM market_rule_sets
WHERE scope = 'FEES'
ORDER BY effective_from ASC
"""

_INSERT_RESULT_SQL = """
INSERT INTO backtest_results (run_id, equity, trades, metrics)
VALUES (%s, %s::jsonb, %s::jsonb, %s::jsonb)
ON CONFLICT (run_id) DO UPDATE
SET equity = EXCLUDED.equity,
    trades = EXCLUDED.trades,
    metrics = EXCLUDED.metrics
"""

_PRUNE_RESULTS_SQL = """
DELETE FROM backtest_results
WHERE run_id IN (
    SELECT r.run_id
    FROM backtest_results r
    JOIN backtest_runs br ON br.id = r.run_id
    WHERE br.user_id = %s
    ORDER BY br.created_at DESC, br.id DESC
    OFFSET %s
)
"""

_MARK_DONE_SQL = """
UPDATE backtest_runs
SET status = 'done', finished_at = now(), error = NULL
WHERE id = %s
"""

_MARK_FAILED_SQL = """
UPDATE backtest_runs
SET status = 'failed', finished_at = now(), error = %s
WHERE id = %s
"""

_INSERT_NOTIFICATION_SQL = """
INSERT INTO notifications (user_id, type, payload, dedupe_key, created_at)
VALUES (%s, 'backtest_done', %s::jsonb, %s, now())
ON CONFLICT (user_id, dedupe_key) DO NOTHING
RETURNING id
"""


@dataclass(frozen=True, slots=True)
class Run:
    """Claimed row from `backtest_runs`."""

    id: str
    user_id: str
    spec: BacktestSpec
    resolved_symbols: tuple[str, ...]
    warnings: tuple[str, ...]


RunExecutor = Callable[[Run, Settings, CostProvider], BacktestResult]
NotificationPublisher = Callable[[str, str, str], None]


def _sanitize_error(exc: BaseException) -> str:
    first_line = str(exc).splitlines()[0] if str(exc) else ""
    cleaned = _SENSITIVE_URL_RE.sub("[redacted]", first_line).strip()
    label = type(exc).__name__
    summary = f"{label}: {cleaned}" if cleaned else label
    return summary[:_MAX_ERROR_LENGTH]


def _load_cost_schedule(conn: psycopg.Connection) -> DatedCostSchedule:
    rows = conn.execute(_FEES_RULES_SQL).fetchall()
    parsed: list[tuple[datetime.date, Mapping[str, object]]] = []
    for effective_from, params in rows:
        param_map = json.loads(params) if isinstance(params, str) else params
        parsed.append((effective_from, param_map))
    return DatedCostSchedule.from_rows(parsed)


def _execute_engine(run: Run, settings: Settings, costs: CostProvider) -> BacktestResult:
    storage_options = settings.storage_options(settings.gold_uri)
    warmup = required_warmup_bars([*run.spec.entry, *run.spec.exit])
    bars = load_bars(
        settings.gold_uri,
        run.resolved_symbols,
        run.spec.from_,
        run.spec.to,
        warmup_days=warmup,
        storage_options=storage_options,
    )
    benchmark = load_benchmark(
        settings.gold_uri,
        run.spec.benchmark.value,
        run.spec.from_,
        run.spec.to,
        storage_options=storage_options,
    )
    return run_backtest(run.spec, bars, costs, benchmark)


def claim_next_run(conn: psycopg.Connection) -> Run | None:
    """Atomically claim the oldest queued backtest run using SKIP LOCKED."""
    with conn.transaction():
        row = conn.execute(_CLAIM_NEXT_RUN_SQL).fetchone()
    if row is None:
        return None
    run_id, user_id, spec_raw, resolved_symbols, warnings = row
    spec_obj = json.loads(spec_raw) if isinstance(spec_raw, str) else spec_raw
    return Run(
        id=str(run_id),
        user_id=str(user_id),
        spec=BacktestSpec.model_validate(spec_obj),
        resolved_symbols=tuple(str(sym) for sym in resolved_symbols),
        warnings=tuple(str(w) for w in warnings),
    )


def _insert_backtest_notification(conn: psycopg.Connection, run: Run, status: str) -> str | None:
    payload = json.dumps({"runId": run.id, "status": status})
    dedupe_key = f"backtest:{run.id}"
    row = conn.execute(_INSERT_NOTIFICATION_SQL, (run.user_id, payload, dedupe_key)).fetchone()
    return str(row[0]) if row is not None else None


def _safe_publish(
    publish_notification: NotificationPublisher | None,
    user_id: str,
    notif_id: str | None,
) -> None:
    if publish_notification is None or notif_id is None:
        return
    try:
        publish_notification(user_id, notif_id, "backtest_done")
    except Exception:
        logger.exception("Failed to publish backtest_done notification %s", notif_id)


def _run_with_timeout(
    executor_fn: RunExecutor,
    run: Run,
    settings: Settings,
    costs: CostProvider,
    timeout_seconds: float,
) -> BacktestResult:
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    future = pool.submit(executor_fn, run, settings, costs)
    try:
        return future.result(timeout=timeout_seconds)
    finally:
        pool.shutdown(wait=False, cancel_futures=True)


def process_run(
    conn: psycopg.Connection,
    settings: Settings,
    run: Run,
    *,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    publish_notification: NotificationPublisher | None = None,
    runner: RunExecutor | None = None,
) -> str:
    """Execute one claimed backtest run, persist result/status, enforce retention, and notify."""
    executor_fn = runner or _execute_engine
    costs = _load_cost_schedule(conn)

    try:
        result = _run_with_timeout(executor_fn, run, settings, costs, timeout_seconds)
    except concurrent.futures.TimeoutError:
        logger.warning("Backtest run %s timed out after %.1fs", run.id, timeout_seconds)
        with conn.transaction():
            conn.execute(_MARK_FAILED_SQL, ("timeout", run.id))
            notif_id = _insert_backtest_notification(conn, run, "failed")
        _safe_publish(publish_notification, run.user_id, notif_id)
        return "failed"
    except Exception as exc:
        logger.exception("Backtest run %s failed", run.id)
        error_text = _sanitize_error(exc)
        with conn.transaction():
            conn.execute(_MARK_FAILED_SQL, (error_text, run.id))
            notif_id = _insert_backtest_notification(conn, run, "failed")
        _safe_publish(publish_notification, run.user_id, notif_id)
        return "failed"

    equity_json = json.dumps([pt.model_dump(mode="json") for pt in result.equity])
    trades_json = json.dumps([tr.model_dump(mode="json") for tr in result.trades])
    metrics_json = json.dumps(result.metrics.model_dump(mode="json"))

    with conn.transaction():
        conn.execute(_INSERT_RESULT_SQL, (run.id, equity_json, trades_json, metrics_json))
        conn.execute(_PRUNE_RESULTS_SQL, (run.user_id, BACKTEST_KEEP_RESULTS))
        conn.execute(_MARK_DONE_SQL, (run.id,))
        notif_id = _insert_backtest_notification(conn, run, "done")

    _safe_publish(publish_notification, run.user_id, notif_id)
    return "done"


def run_worker(
    settings: Settings,
    *,
    once: bool = False,
    poll_interval_s: float = DEFAULT_POLL_INTERVAL_SECONDS,
    stop_event: threading.Event | None = None,
) -> int:
    """Poll `backtest_runs` and process queued runs until stopped (or once if `once=True`)."""
    stop = stop_event or threading.Event()
    valkey = redis.Redis.from_url(os.environ.get("VALKEY_URL", DEFAULT_VALKEY_URL))
    publish_notification = build_user_notifier(valkey)
    processed = 0
    try:
        with connect(settings) as conn:
            while not stop.is_set():
                run = claim_next_run(conn)
                if run is None:
                    if once:
                        break
                    stop.wait(poll_interval_s)
                    continue
                process_run(conn, settings, run, publish_notification=publish_notification)
                processed += 1
                if once:
                    break
    finally:
        valkey.close()
    return processed

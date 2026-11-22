from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

import psycopg
from psycopg.types.json import Jsonb

JobStatus = Literal["success", "partial", "failed"]


@dataclass(frozen=True, slots=True)
class JobOutcome:
    rows: int
    status: JobStatus
    detail: dict[str, object]


def run_job(
    conn: psycopg.Connection,
    job: str,
    partition: str,
    fn: Callable[[], JobOutcome],
) -> JobOutcome:
    """Run `fn` and record the attempt in `job_runs`.

    The `running` row is committed first so it is visible while `fn` works. On
    success, `fn`'s uncommitted writes commit together with the final status. On
    failure, uncommitted writes are rolled back, `failed` is recorded in a fresh
    committed statement, and the original exception is re-raised.

    `fn` may commit part of its work itself (e.g. per-symbol ingest); a rollback
    only undoes the uncommitted tail, so such partial work survives a failure.
    """
    run_id = _start_run(conn, job, partition)
    try:
        outcome = fn()
        _finish_run(conn, run_id, outcome)
    except BaseException as exc:
        conn.rollback()
        _record_failure(conn, run_id, exc)
        raise
    return outcome


def _start_run(conn: psycopg.Connection, job: str, partition: str) -> int:
    row = conn.execute(
        "INSERT INTO job_runs (job, partition, started_at, status)"
        " VALUES (%s, %s, now(), 'running') RETURNING id",
        (job, partition),
    ).fetchone()
    conn.commit()
    if row is None:
        raise RuntimeError("INSERT INTO job_runs returned no id; check the job_runs table")
    return int(row[0])


def _finish_run(conn: psycopg.Connection, run_id: int, outcome: JobOutcome) -> None:
    conn.execute(
        "UPDATE job_runs SET finished_at = now(), status = %s, rows = %s, detail = %s"
        " WHERE id = %s",
        (outcome.status, outcome.rows, Jsonb(outcome.detail), run_id),
    )
    conn.commit()


def _record_failure(conn: psycopg.Connection, run_id: int, exc: BaseException) -> None:
    try:
        conn.execute(
            "UPDATE job_runs SET finished_at = now(), status = 'failed', error = %s WHERE id = %s",
            (repr(exc), run_id),
        )
        conn.commit()
    except psycopg.Error as recording_error:
        # Chain so the original failure stays the primary traceback.
        raise exc from recording_error

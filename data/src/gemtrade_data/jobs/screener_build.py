import datetime
from collections.abc import Callable, Sequence

from gemtrade_data.config import Settings
from gemtrade_data.db.connection import connect
from gemtrade_data.db.job_runs import JobOutcome, run_job
from gemtrade_data.screener.dbt_runner import DbtRunResult, run_dbt

JOB_NAME = "screener_build"
DBT_BUILD_ARGS: tuple[str, ...] = ("build", "--select", "+screener_snapshot+")


def build_screener(
    settings: Settings,
    *,
    runner: Callable[[Sequence[str], str], DbtRunResult] = run_dbt,
) -> JobOutcome:
    """Build gold.screener_snapshot (+ upstream & history) via dbt and record in job_runs."""
    with connect(settings) as conn:

        def _work() -> JobOutcome:
            result = runner(list(DBT_BUILD_ARGS), settings.database_url)
            if not result.success:
                return JobOutcome(
                    rows=0,
                    status="failed",
                    detail={
                        "as_of": None,
                        "rows": 0,
                        "failed_nodes": list(result.failed_nodes),
                    },
                )
            row = conn.execute("SELECT max(as_of), count(*) FROM gold.screener_snapshot").fetchone()
            as_of = row[0] if row is not None else None
            row_count = int(row[1]) if row is not None else 0
            as_of_str = as_of.isoformat() if isinstance(as_of, datetime.date) else None
            return JobOutcome(
                rows=row_count,
                status="success",
                detail={
                    "as_of": as_of_str,
                    "rows": row_count,
                    "failed_nodes": [],
                },
            )

        return run_job(conn, JOB_NAME, "all", _work)

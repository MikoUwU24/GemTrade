"""F-29 BR-152: news older than 90 days is deleted (tags cascade)."""

from datetime import datetime, timedelta

import psycopg

from gemtrade_data.db.job_runs import JobOutcome

JOB_NAME = "purge_news"
NEWS_RETENTION_DAYS = 90


def purge_news(conn: psycopg.Connection, *, now: datetime) -> JobOutcome:
    cutoff = now - timedelta(days=NEWS_RETENTION_DAYS)
    cursor = conn.execute("DELETE FROM news_items WHERE published_at < %s", (cutoff,))
    deleted = cursor.rowcount
    return JobOutcome(rows=deleted, status="success", detail={"cutoff": cutoff.isoformat()})

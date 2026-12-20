"""F-29: fetch every enabled RSS source (BR-150, BR-151, BR-153, BR-161, BR-166).

Each source runs in its own transaction, so one failing feed never rolls back or blocks another.
A source failing NEWS_SOURCE_ALERT_FAILURES times in a row is listed under `alerting` in the
`job_runs` detail and logged as a warning; Grafana "Sức khỏe dữ liệu" shows it (S12 R6).
"""

import logging
from datetime import datetime

import httpx
import psycopg

from gemtrade_data.db.job_runs import JobOutcome, JobStatus
from gemtrade_data.news.feeds import FeedError, fetch_feed, parse_feed
from gemtrade_data.news.store import (
    insert_entries,
    load_enabled_sources,
    load_tag_vocabulary,
    record_failure,
    record_success,
    refresh_aliases,
)

logger = logging.getLogger(__name__)

JOB_NAME = "fetch_news"
NEWS_SOURCE_ALERT_FAILURES = 4


def fetch_news(conn: psycopg.Connection, *, client: httpx.Client, now: datetime) -> JobOutcome:
    sources = load_enabled_sources(conn)
    refresh_aliases(conn)
    vocabulary = load_tag_vocabulary(conn)
    conn.commit()
    inserted = 0
    failed: list[str] = []
    alerting: list[str] = []
    for source in sources:
        try:
            content = fetch_feed(client, source.feed_url)
            entries = parse_feed(content, fetched_at=now)
            inserted += insert_entries(conn, source, entries, vocabulary=vocabulary, fetched_at=now)
            record_success(conn, source.id, now)
            conn.commit()
        except (FeedError, psycopg.Error) as error:
            conn.rollback()
            failures = record_failure(conn, source.id, now, str(error))
            conn.commit()
            failed.append(source.id)
            logger.info("news source %s failed (%d in a row): %s", source.id, failures, error)
            if failures >= NEWS_SOURCE_ALERT_FAILURES:
                alerting.append(source.id)
                logger.warning(
                    "news source %s has failed %d times in a row; check the feed or disable it",
                    source.id,
                    failures,
                )
    status: JobStatus = "partial" if failed else "success"
    detail: dict[str, object] = {
        "sources": len(sources),
        "inserted": inserted,
        "failed": failed,
        "alerting": alerting,
    }
    return JobOutcome(rows=inserted, status=status, detail=detail)

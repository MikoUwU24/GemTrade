"""Persist feed entries: dedupe (BR-151), tag (BR-153) and track source health (BR-166)."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

import psycopg

from gemtrade_data.news.feeds import FeedEntry
from gemtrade_data.news.normalize import title_key
from gemtrade_data.news.tagging import tag_symbols

VN_REGION = "vn"
# Same window as the purge job (BR-152): older feed items would be inserted and purged every night.
NEWS_RETENTION_DAYS = 90
ERROR_MAX_CHARS = 500

# BR-151: one row per URL, and one per (region, title) within 24 h either side (BR-166: per region).
_INSERT_ITEM = """
INSERT INTO news_items
  (source_id, region, url, title, summary, title_key, language, published_at, fetched_at)
SELECT %(source_id)s, %(region)s, %(url)s, %(title)s, %(summary)s, %(title_key)s, %(language)s,
       %(published_at)s, %(fetched_at)s
WHERE NOT EXISTS (
  SELECT 1 FROM news_items
  WHERE region = %(region)s
    AND title_key = %(title_key)s
    AND published_at > %(published_at)s - interval '24 hours'
    AND published_at < %(published_at)s + interval '24 hours'
)
ON CONFLICT (url) DO NOTHING
RETURNING id
"""


@dataclass(frozen=True, slots=True)
class NewsSource:
    id: str
    region: str
    feed_url: str
    language: str
    consecutive_failures: int


@dataclass(frozen=True, slots=True)
class TagVocabulary:
    known: frozenset[str]
    excluded: frozenset[str]


def load_enabled_sources(conn: psycopg.Connection) -> list[NewsSource]:
    rows = conn.execute(
        "SELECT id, region, feed_url, language, consecutive_failures"
        " FROM news_sources WHERE enabled ORDER BY id"
    ).fetchall()
    return [NewsSource(*row) for row in rows]


def load_tag_vocabulary(conn: psycopg.Connection) -> TagVocabulary:
    """VN listed stocks and ETFs (R5) minus the exclusion list."""
    known = conn.execute(
        "SELECT symbol FROM instruments"
        " WHERE market = 'vn' AND exchange IN ('HOSE', 'HNX', 'UPCOM')"
        " AND kind IN ('stock', 'etf') AND status <> 'delisted'"
    ).fetchall()
    excluded = conn.execute("SELECT word FROM news_tag_exclusions").fetchall()
    return TagVocabulary(
        known=frozenset(row[0] for row in known),
        excluded=frozenset(row[0] for row in excluded),
    )


def insert_entries(
    conn: psycopg.Connection,
    source: NewsSource,
    entries: Sequence[FeedEntry],
    *,
    vocabulary: TagVocabulary,
    fetched_at: datetime,
) -> int:
    """Insert new entries of one source; returns how many rows were added."""
    inserted = 0
    oldest = fetched_at - timedelta(days=NEWS_RETENTION_DAYS)
    for entry in entries:
        if entry.published_at < oldest:
            continue
        row = conn.execute(
            _INSERT_ITEM,
            {
                "source_id": source.id,
                "region": source.region,
                "url": entry.url,
                "title": entry.title,
                "summary": entry.summary,
                "title_key": title_key(entry.title),
                "language": source.language,
                "published_at": entry.published_at,
                "fetched_at": fetched_at,
            },
        ).fetchone()
        if row is None:
            continue
        inserted += 1
        # BR-165 / R5: only VN news is tagged until international tagging exists (F-31).
        if source.region == VN_REGION:
            _tag(conn, row[0], f"{entry.title} {entry.summary}", vocabulary)
    return inserted


def _tag(conn: psycopg.Connection, news_id: int, text: str, vocabulary: TagVocabulary) -> None:
    symbols = tag_symbols(text, known=vocabulary.known, excluded=vocabulary.excluded)
    for symbol in symbols:
        conn.execute(
            "INSERT INTO news_item_symbols (news_id, symbol) VALUES (%s, %s)"
            " ON CONFLICT DO NOTHING",
            (news_id, symbol),
        )


def record_success(conn: psycopg.Connection, source_id: str, at: datetime) -> None:
    conn.execute(
        "UPDATE news_sources SET consecutive_failures = 0, last_error = NULL,"
        " last_fetched_at = %s, updated_at = %s WHERE id = %s",
        (at, at, source_id),
    )


def record_failure(conn: psycopg.Connection, source_id: str, at: datetime, error: str) -> int:
    """Count one more failure in a row; returns the new count."""
    row = conn.execute(
        "UPDATE news_sources SET consecutive_failures = consecutive_failures + 1,"
        " last_error = %s, updated_at = %s WHERE id = %s RETURNING consecutive_failures",
        (error[:ERROR_MAX_CHARS], at, source_id),
    ).fetchone()
    return 0 if row is None else int(row[0])

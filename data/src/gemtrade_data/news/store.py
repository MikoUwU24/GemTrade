"""Persist feed entries: dedupe (BR-151), tag (BR-153, BR-161) and track source health (BR-166)."""

from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta

import psycopg

from gemtrade_data.international.markets import INTERNATIONAL_MARKETS, NEWS_REGION_MARKETS
from gemtrade_data.news.feeds import FeedEntry
from gemtrade_data.news.intl_tagging import alias_of, tag_international
from gemtrade_data.news.normalize import title_key
from gemtrade_data.news.tagging import tag_symbols

VN_REGION = "vn"
# Same window as the purge job (BR-152): older feed items would be inserted and purged every night.
NEWS_RETENTION_DAYS = 90
ERROR_MAX_CHARS = 500
ALIAS_MIN_CHARS = 2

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
class IntlVocabulary:
    """Symbols of one region and the enabled names (lower case) that tag them."""

    known: frozenset[str]
    aliases: Mapping[str, frozenset[str]]


@dataclass(frozen=True, slots=True)
class TagVocabulary:
    known: frozenset[str]
    excluded: frozenset[str]
    international: Mapping[str, IntlVocabulary] = field(default_factory=dict)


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
        international={
            region: load_intl_vocabulary(conn, region) for region in NEWS_REGION_MARKETS
        },
    )


def load_intl_vocabulary(conn: psycopg.Connection, region: str) -> IntlVocabulary:
    """Listed stocks of the region's markets only, so a US article never tags a VN symbol."""
    rows = conn.execute(
        "SELECT i.symbol, a.alias FROM instruments i"
        " LEFT JOIN news_symbol_aliases a ON a.symbol = i.symbol AND a.enabled"
        " WHERE i.market = ANY(%s) AND i.kind = 'stock' AND i.status <> 'delisted'",
        (list(NEWS_REGION_MARKETS[region]),),
    ).fetchall()
    aliases: defaultdict[str, set[str]] = defaultdict(set)
    for symbol, alias in rows:
        if alias is not None:
            aliases[alias.lower()].add(symbol)
    return IntlVocabulary(
        known=frozenset(row[0] for row in rows),
        aliases={alias: frozenset(symbols) for alias, symbols in aliases.items()},
    )


def refresh_aliases(conn: psycopg.Connection) -> int:
    """Add the alias of every international stock that has none yet; returns how many were added.

    Existing rows are left alone, so an alias an admin turned off stays off.
    """
    stopwords = {
        row[0].lower() for row in conn.execute("SELECT word FROM news_alias_stopwords").fetchall()
    }
    names = conn.execute(
        "SELECT i.symbol, i.name FROM instruments i"
        " WHERE i.market = ANY(%s) AND i.kind = 'stock' AND i.status <> 'delisted'"
        " AND i.name IS NOT NULL"
        " ORDER BY i.symbol",
        (list(INTERNATIONAL_MARKETS),),
    ).fetchall()
    rows = [
        (symbol, alias, alias.lower() not in stopwords)
        for symbol, name in names
        if len(alias := alias_of(name)) >= ALIAS_MIN_CHARS
    ]
    with conn.cursor() as cursor:
        cursor.executemany(
            "INSERT INTO news_symbol_aliases (symbol, alias, enabled) VALUES (%s, %s, %s)"
            " ON CONFLICT (symbol, alias) DO NOTHING",
            rows,
        )
        return max(cursor.rowcount, 0)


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
        # BR-165: only new items are tagged; a later alias never changes old news.
        text = f"{entry.title} {entry.summary}"
        _save_tags(conn, row[0], _symbols_in(text, source.region, vocabulary))
    return inserted


def _symbols_in(text: str, region: str, vocabulary: TagVocabulary) -> list[str]:
    if region == VN_REGION:
        return tag_symbols(text, known=vocabulary.known, excluded=vocabulary.excluded)
    intl = vocabulary.international.get(region)
    return [] if intl is None else tag_international(text, aliases=intl.aliases, known=intl.known)


def _save_tags(conn: psycopg.Connection, news_id: int, symbols: Sequence[str]) -> None:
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

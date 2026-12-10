from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import psycopg
import pytest

from gemtrade_data.news.feeds import FeedEntry
from gemtrade_data.news.store import (
    NewsSource,
    TagVocabulary,
    insert_entries,
    record_failure,
    record_success,
)

NOW = datetime(2030, 3, 6, 5, 0, tzinfo=UTC)
VN = NewsSource("test-vn", "vn", "https://feed.test/vn.rss", "vi", 0)
VN_OTHER = NewsSource("test-vn-2", "vn", "https://feed.test/vn2.rss", "vi", 0)
US = NewsSource("test-us", "us", "https://feed.test/us.rss", "en", 0)
VOCABULARY = TagVocabulary(known=frozenset({"FPT", "HPG", "VND"}), excluded=frozenset({"VND"}))


@pytest.fixture
def news_conn(db_conn: psycopg.Connection) -> Iterator[psycopg.Connection]:
    db_conn.execute("TRUNCATE news_items, news_item_symbols CASCADE")
    db_conn.execute("DELETE FROM news_sources")
    for source in (VN, VN_OTHER, US):
        db_conn.execute(
            "INSERT INTO news_sources (id, name, region, feed_url, language)"
            " VALUES (%s, %s, %s, %s, %s)",
            (source.id, source.id, source.region, source.feed_url, source.language),
        )
    yield db_conn


def _entry(url: str, title: str, published_at: datetime, summary: str = "") -> FeedEntry:
    return FeedEntry(url=url, title=title, summary=summary, published_at=published_at)


def _insert(conn: psycopg.Connection, source: NewsSource, *entries: FeedEntry) -> int:
    return insert_entries(conn, source, entries, vocabulary=VOCABULARY, fetched_at=NOW)


def _count(conn: psycopg.Connection) -> int:
    row = conn.execute("SELECT count(*) FROM news_items").fetchone()
    assert row is not None
    return int(row[0])


@pytest.mark.db
def test_same_url_is_stored_once(news_conn: psycopg.Connection) -> None:
    first = _entry("https://feed.test/a", "Tin A", NOW)
    assert _insert(news_conn, VN, first) == 1
    assert _insert(news_conn, VN_OTHER, _entry("https://feed.test/a", "Tin A khác", NOW)) == 0
    assert _count(news_conn) == 1


@pytest.mark.db
def test_same_title_within_24_hours_in_one_region_is_a_duplicate(
    news_conn: psycopg.Connection,
) -> None:
    _insert(news_conn, VN, _entry("https://feed.test/a", "FPT lãi quý I!", NOW))
    later = NOW + timedelta(hours=23)
    assert _insert(news_conn, VN_OTHER, _entry("https://feed.test/b", "fpt lãi quý i", later)) == 0
    assert _insert(news_conn, US, _entry("https://feed.test/c", "FPT lãi quý I!", later)) == 1
    day_after = NOW + timedelta(hours=25)
    assert (
        _insert(news_conn, VN_OTHER, _entry("https://feed.test/d", "FPT lãi quý I", day_after)) == 1
    )
    assert _count(news_conn) == 3


@pytest.mark.db
def test_tags_only_vn_items_and_skips_excluded_words(news_conn: psycopg.Connection) -> None:
    _insert(news_conn, VN, _entry("https://feed.test/a", "FPT và VND", NOW, summary="HPG tăng"))
    _insert(news_conn, US, _entry("https://feed.test/b", "FPT in the US", NOW))
    rows = news_conn.execute(
        "SELECT i.region, s.symbol FROM news_item_symbols s JOIN news_items i ON i.id = s.news_id"
        " ORDER BY s.symbol"
    ).fetchall()
    assert rows == [("vn", "FPT"), ("vn", "HPG")]


@pytest.mark.db
def test_failure_counter_counts_in_a_row_and_resets_on_success(
    news_conn: psycopg.Connection,
) -> None:
    assert record_failure(news_conn, VN.id, NOW, "HTTP 500") == 1
    assert record_failure(news_conn, VN.id, NOW, "HTTP 500") == 2
    record_success(news_conn, VN.id, NOW)
    row = news_conn.execute(
        "SELECT consecutive_failures, last_error, last_fetched_at FROM news_sources WHERE id = %s",
        (VN.id,),
    ).fetchone()
    assert row == (0, None, NOW)

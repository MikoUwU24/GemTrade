from datetime import UTC, datetime, timedelta

import psycopg
import pytest

from gemtrade_data.jobs.news_retention import NEWS_RETENTION_DAYS, purge_news

NOW = datetime(2030, 6, 1, 3, 0, tzinfo=UTC)


@pytest.mark.db
def test_purges_items_older_than_90_days_with_their_tags(db_conn: psycopg.Connection) -> None:
    db_conn.execute("TRUNCATE news_items, news_item_symbols CASCADE")
    db_conn.execute("DELETE FROM news_sources")
    db_conn.execute(
        "INSERT INTO news_sources (id, name, region, feed_url, language)"
        " VALUES ('keep-src', 'Keep', 'vn', 'https://feed.test/k.rss', 'vi')"
    )
    for url, age_days in (
        ("https://feed.test/new", NEWS_RETENTION_DAYS - 1),
        ("https://feed.test/old", NEWS_RETENTION_DAYS + 1),
    ):
        published = NOW - timedelta(days=age_days)
        row = db_conn.execute(
            "INSERT INTO news_items (source_id, region, url, title, title_key, language,"
            " published_at, fetched_at) VALUES ('keep-src', 'vn', %s, %s, %s, 'vi', %s, %s)"
            " RETURNING id",
            (url, url, url, published, published),
        ).fetchone()
        assert row is not None
        db_conn.execute(
            "INSERT INTO news_item_symbols (news_id, symbol) VALUES (%s, 'FPT')", (row[0],)
        )

    outcome = purge_news(db_conn, now=NOW)

    assert outcome.rows == 1
    urls = db_conn.execute("SELECT url FROM news_items").fetchall()
    assert urls == [("https://feed.test/new",)]
    tags = db_conn.execute("SELECT count(*) FROM news_item_symbols").fetchone()
    assert tags == (1,)

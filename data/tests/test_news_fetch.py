from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

import httpx
import psycopg
import pytest

from gemtrade_data.jobs.news_fetch import NEWS_SOURCE_ALERT_FAILURES, fetch_news

FIXTURES = Path(__file__).parent / "fixtures" / "news"
NOW = datetime(2030, 3, 6, 5, 0, tzinfo=UTC)
OK_URL = "https://feed.test/ok.rss"
BAD_URL = "https://feed.test/bad.rss"


@pytest.fixture
def news_conn(db_conn: psycopg.Connection) -> Iterator[psycopg.Connection]:
    db_conn.execute("TRUNCATE news_items, news_item_symbols CASCADE")
    db_conn.execute("DELETE FROM news_sources")
    db_conn.execute(
        "INSERT INTO news_sources (id, name, region, feed_url, language) VALUES"
        " ('bad-source', 'Bad', 'vn', %s, 'vi'), ('ok-source', 'Ok', 'vn', %s, 'vi')",
        (BAD_URL, OK_URL),
    )
    db_conn.execute(
        "INSERT INTO instruments (symbol, exchange, kind, name, price_scale)"
        " VALUES ('FPT', 'HOSE', 'stock', 'FPT', 0), ('HPG', 'HOSE', 'stock', 'HPG', 0)"
    )
    db_conn.commit()
    yield db_conn
    db_conn.rollback()
    db_conn.execute("TRUNCATE news_items, news_item_symbols CASCADE")
    db_conn.execute("DELETE FROM news_sources")
    db_conn.execute("DELETE FROM instruments WHERE symbol IN ('FPT', 'HPG')")
    db_conn.commit()


def _client() -> httpx.Client:
    body = (FIXTURES / "vietstock.xml").read_bytes()

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == BAD_URL:
            return httpx.Response(500)
        return httpx.Response(200, content=body)

    return httpx.Client(transport=httpx.MockTransport(handler))


def _failures(conn: psycopg.Connection, source_id: str) -> int:
    row = conn.execute(
        "SELECT consecutive_failures FROM news_sources WHERE id = %s", (source_id,)
    ).fetchone()
    assert row is not None
    return int(row[0])


@pytest.mark.db
def test_a_failing_source_does_not_block_the_others(news_conn: psycopg.Connection) -> None:
    with _client() as client:
        outcome = fetch_news(news_conn, client=client, now=NOW)

    assert outcome.status == "partial"
    assert outcome.rows == 2
    assert outcome.detail["failed"] == ["bad-source"]
    assert outcome.detail["alerting"] == []
    assert _failures(news_conn, "bad-source") == 1
    assert _failures(news_conn, "ok-source") == 0
    tags = news_conn.execute("SELECT symbol FROM news_item_symbols ORDER BY symbol").fetchall()
    assert tags == [("FPT",), ("HPG",)]


@pytest.mark.db
def test_a_source_failing_four_times_in_a_row_is_alerting(news_conn: psycopg.Connection) -> None:
    with _client() as client:
        for _ in range(NEWS_SOURCE_ALERT_FAILURES - 1):
            fetch_news(news_conn, client=client, now=NOW)
        outcome = fetch_news(news_conn, client=client, now=NOW)

    assert outcome.detail["alerting"] == ["bad-source"]
    assert _failures(news_conn, "bad-source") == NEWS_SOURCE_ALERT_FAILURES
    assert outcome.rows == 0  # the second run finds nothing new


@pytest.mark.db
def test_all_sources_healthy_is_success(news_conn: psycopg.Connection) -> None:
    news_conn.execute("UPDATE news_sources SET enabled = false WHERE id = 'bad-source'")
    news_conn.commit()
    with _client() as client:
        outcome = fetch_news(news_conn, client=client, now=NOW)

    assert outcome.status == "success"
    assert outcome.detail["sources"] == 1


@pytest.mark.db
def test_a_database_error_in_one_source_is_counted_and_does_not_stop_the_others(
    news_conn: psycopg.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    from gemtrade_data.jobs import news_fetch

    real_insert = news_fetch.insert_entries

    def failing_for_bad(conn, source, entries, **kwargs):  # type: ignore[no-untyped-def]
        if source.id == "bad-source":
            raise psycopg.errors.CheckViolation("title too long")
        return real_insert(conn, source, entries, **kwargs)

    monkeypatch.setattr(news_fetch, "insert_entries", failing_for_bad)
    news_conn.execute(
        "UPDATE news_sources SET feed_url = %s WHERE id = 'bad-source'",
        ("https://feed.test/bad2.rss",),
    )
    news_conn.commit()
    with _client() as client:
        outcome = fetch_news(news_conn, client=client, now=NOW)

    assert outcome.status == "partial"
    assert outcome.detail["failed"] == ["bad-source"]
    assert outcome.rows == 2
    assert _failures(news_conn, "bad-source") == 1

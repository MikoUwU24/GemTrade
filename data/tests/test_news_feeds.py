from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest

from gemtrade_data.news.feeds import (
    FEED_MAX_BYTES,
    NEWS_TITLE_MAX_CHARS,
    FeedError,
    fetch_feed,
    parse_feed,
)

FIXTURES = Path(__file__).parent / "fixtures" / "news"
FETCHED_AT = datetime(2030, 3, 6, 5, 0, tzinfo=UTC)  # 12:00 VN


def _read(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def test_parses_rss_items_with_vn_dates_in_utc_and_skips_items_without_link() -> None:
    entries = parse_feed(_read("vietstock.xml"), fetched_at=FETCHED_AT)
    assert [entry.url for entry in entries] == [
        "https://vietstock.vn/2030/03/fpt-ky-hop-dong-mau-1.htm",
        "https://vietstock.vn/2030/03/khoi-ngoai-mau-2.htm",
    ]
    first = entries[0]
    assert first.title == "FPT ký hợp đồng mẫu với đối tác (bài mẫu kiểm thử)"
    assert first.summary == "Tóm tắt mẫu nhắc tới FPT và HPG."
    assert first.published_at == datetime(2030, 3, 6, 3, 35, tzinfo=UTC)  # 10:35 VN
    assert entries[1].title == "Khối ngoại bán ròng VND & VCB (bài mẫu)"


def test_missing_publication_date_falls_back_to_fetch_time() -> None:
    entries = parse_feed(_read("vnexpress.xml"), fetched_at=FETCHED_AT)
    assert entries[0].summary == "Tóm tắt mẫu về giá vàng."
    assert entries[1].published_at == FETCHED_AT


def test_publication_date_in_the_future_is_clamped_to_fetch_time() -> None:
    entries = parse_feed(_read("vnexpress.xml"), fetched_at=datetime(2030, 3, 6, 1, 0, tzinfo=UTC))
    assert entries[0].published_at == datetime(2030, 3, 6, 1, 0, tzinfo=UTC)


def test_parses_rss_1_items_and_falls_back_to_fetch_time_without_a_date() -> None:
    entries = parse_feed(_read("rss1.xml"), fetched_at=FETCHED_AT)
    assert [entry.url for entry in entries] == [
        "https://example.com/news/dated",
        "https://example.com/news/undated",
    ]
    assert entries[0].summary == "Short sample summary."
    assert entries[0].published_at == datetime(2030, 3, 6, 4, 0, tzinfo=UTC)  # 13:00 Tokyo
    assert entries[1].published_at == FETCHED_AT


def test_parses_atom_entries() -> None:
    entries = parse_feed(_read("atom.xml"), fetched_at=FETCHED_AT)
    assert len(entries) == 1
    assert entries[0].url == "https://example.com/news/sample-1"
    assert entries[0].published_at == datetime(2030, 3, 6, 4, 30, tzinfo=UTC)


def test_broken_xml_raises_feed_error() -> None:
    with pytest.raises(FeedError):
        parse_feed(_read("broken.xml"), fetched_at=FETCHED_AT)


def test_rejects_a_document_type_declaration() -> None:
    doctype = b'<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "x">]><rss><channel></channel></rss>'
    with pytest.raises(FeedError):
        parse_feed(doctype, fetched_at=FETCHED_AT)


def test_fetch_raises_on_http_errors_and_oversized_bodies() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/missing.rss":
            return httpx.Response(404)
        if request.url.path == "/huge.rss":
            return httpx.Response(200, content=b"x" * (FEED_MAX_BYTES + 1))
        return httpx.Response(200, content=b"<rss/>")

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        assert fetch_feed(client, "https://feed.test/ok.rss") == b"<rss/>"
        with pytest.raises(FeedError, match="404"):
            fetch_feed(client, "https://feed.test/missing.rss")
        with pytest.raises(FeedError, match="too large"):
            fetch_feed(client, "https://feed.test/huge.rss")


def test_skips_items_whose_link_is_not_http() -> None:
    rss = (
        b'<?xml version="1.0"?><rss version="2.0"><channel>'
        b"<item><title>Bad</title><link>javascript:alert(1)</link></item>"
        b"<item><title>Relative</title><link>/news/1</link></item>"
        b"<item><title>Good</title><link>https://news.test/good</link></item>"
        b"</channel></rss>"
    )
    entries = parse_feed(rss, fetched_at=FETCHED_AT)
    assert [entry.url for entry in entries] == ["https://news.test/good"]


def test_shortens_long_titles_and_keeps_scheme_case_strict() -> None:
    long_title = "Tiêu đề rất dài " * 60
    rss = (
        '<?xml version="1.0"?><rss version="2.0"><channel>'
        f"<item><title>{long_title}</title><link>https://news.test/long</link></item>"
        "<item><title>Upper</title><link>HTTPS://news.test/upper</link></item>"
        "</channel></rss>"
    ).encode()
    entries = parse_feed(rss, fetched_at=FETCHED_AT)
    assert [entry.url for entry in entries] == ["https://news.test/long"]
    assert len(entries[0].title) <= NEWS_TITLE_MAX_CHARS


def test_publication_time_is_kept_to_the_millisecond() -> None:
    fetched = datetime(2030, 3, 6, 5, 0, 0, 123_456, tzinfo=UTC)
    entries = parse_feed(_read("vnexpress.xml"), fetched_at=fetched)
    assert entries[1].published_at.microsecond == 123_000

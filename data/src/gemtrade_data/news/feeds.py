"""Fetch and parse RSS 2.0, RSS 1.0 (RDF) and Atom feeds with the standard library (BR-150).

feedparser was rejected for its PSF-licensed dependency. The parser reads only what F-29 stores
(link, title, summary, publication time) and refuses any document type declaration, so entity
tricks never reach expat.
"""

import xml.etree.ElementTree as ElementTree
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime

import httpx

from gemtrade_data.news.normalize import clean_summary, clean_text

FEED_MAX_BYTES = 2 * 1024 * 1024
# news_items.title CHECK allows 500 characters.
NEWS_TITLE_MAX_CHARS = 500
MICROSECONDS_PER_MILLISECOND = 1_000
FEED_TIMEOUT_SECONDS = 15.0
HTTP_ERROR_MIN = 400
USER_AGENT = "GemTrade news reader (+https://github.com/gemtrade)"

_ATOM = "{http://www.w3.org/2005/Atom}"
_RDF_ROOT = "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}RDF"
_RSS1 = "{http://purl.org/rss/1.0/}"
_DUBLIN_CORE = "{http://purl.org/dc/elements/1.1/}"
# news_items.url only accepts absolute web links; javascript: or relative links are skipped.
_WEB_LINK_PREFIXES = ("https://", "http://")


class FeedError(Exception):
    """The feed could not be fetched or parsed; the source counts one failure (BR-166)."""


@dataclass(frozen=True, slots=True)
class FeedEntry:
    url: str
    title: str
    summary: str
    published_at: datetime


def fetch_feed(client: httpx.Client, url: str) -> bytes:
    """GET the feed; HTTP errors, timeouts and bodies over FEED_MAX_BYTES raise FeedError."""
    try:
        with client.stream(
            "GET",
            url,
            timeout=FEED_TIMEOUT_SECONDS,
            headers={"User-Agent": USER_AGENT},
            follow_redirects=True,
        ) as response:
            if response.status_code >= HTTP_ERROR_MIN:
                raise FeedError(f"{url} answered HTTP {response.status_code}")
            body = bytearray()
            for chunk in response.iter_bytes():
                body.extend(chunk)
                if len(body) > FEED_MAX_BYTES:
                    raise FeedError(f"{url} is too large (over {FEED_MAX_BYTES} bytes)")
            return bytes(body)
    except httpx.HTTPError as error:
        raise FeedError(f"{url} could not be fetched: {error}") from error


def parse_feed(content: bytes, *, fetched_at: datetime) -> list[FeedEntry]:
    """Entries with a link and a title; missing or future dates become `fetched_at`."""
    if b"<!DOCTYPE" in content[:2048].upper():
        raise FeedError("feed declares a DOCTYPE; refused")
    try:
        root = ElementTree.fromstring(content)
    except ElementTree.ParseError as error:
        raise FeedError(f"feed is not well-formed XML: {error}") from error
    if root.tag == f"{_ATOM}feed":
        raw = [_atom_entry(node) for node in root.iter(f"{_ATOM}entry")]
    elif root.tag == _RDF_ROOT:
        raw = [_rss1_item(node) for node in root.iter(f"{_RSS1}item")]
    else:
        raw = [_rss_item(node) for node in root.iter("item")]
    return [
        _finish(item, fetched_at)
        for item in raw
        if item is not None and item.url.startswith(_WEB_LINK_PREFIXES)
    ]


@dataclass(frozen=True, slots=True)
class _RawItem:
    url: str
    title: str
    summary: str
    published_at: datetime | None


def _text(node: ElementTree.Element, tag: str) -> str:
    child = node.find(tag)
    return "" if child is None or child.text is None else child.text


def _rss_item(node: ElementTree.Element) -> _RawItem | None:
    url = _text(node, "link").strip()
    title = _title(_text(node, "title"))
    if not url or not title:
        return None
    summary = clean_summary(_text(node, "description"))
    return _RawItem(url, title, summary, _rfc822(_text(node, "pubDate")))


def _rss1_item(node: ElementTree.Element) -> _RawItem | None:
    url = _text(node, f"{_RSS1}link").strip()
    title = _title(_text(node, f"{_RSS1}title"))
    if not url or not title:
        return None
    summary = clean_summary(_text(node, f"{_RSS1}description"))
    return _RawItem(url, title, summary, _iso(_text(node, f"{_DUBLIN_CORE}date")))


def _atom_entry(node: ElementTree.Element) -> _RawItem | None:
    links = node.findall(f"{_ATOM}link")
    alternate = next((link for link in links if link.get("rel", "alternate") == "alternate"), None)
    url = "" if alternate is None else (alternate.get("href") or "").strip()
    title = _title(_text(node, f"{_ATOM}title"))
    if not url or not title:
        return None
    summary = _text(node, f"{_ATOM}summary") or _text(node, f"{_ATOM}content")
    stamp = _text(node, f"{_ATOM}published") or _text(node, f"{_ATOM}updated")
    return _RawItem(url, title, clean_summary(summary), _iso(stamp))


def _title(raw: str) -> str:
    return clean_text(raw)[:NEWS_TITLE_MAX_CHARS].rstrip()


def _rfc822(raw: str) -> datetime | None:
    if not raw.strip():
        return None
    try:
        parsed = parsedate_to_datetime(raw.strip())
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def _iso(raw: str) -> datetime | None:
    if not raw.strip():
        return None
    try:
        parsed = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def _finish(item: _RawItem, fetched_at: datetime) -> FeedEntry:
    published = item.published_at
    if published is None or published > fetched_at:
        published = fetched_at
    # Millisecond precision: the API's keyset cursor travels through JavaScript Dates.
    millis = published.microsecond // MICROSECONDS_PER_MILLISECOND * MICROSECONDS_PER_MILLISECOND
    return FeedEntry(
        item.url, item.title, item.summary, published.replace(microsecond=millis).astimezone(UTC)
    )

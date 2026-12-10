"""Text clean-up for RSS titles and summaries.

BR-150: only the headline and the source's own short summary are kept.
"""

import html
import re
import unicodedata

NEWS_SUMMARY_MAX_CHARS = 500
ELLIPSIS = "…"

_TAG = re.compile(r"<[^>]+>")
_SPACE = re.compile(r"\s+")
_PUNCTUATION = re.compile(r"[^\w\s]", re.UNICODE)


def clean_text(raw: str) -> str:
    """Drop HTML tags, decode entities and collapse whitespace."""
    without_tags = _TAG.sub(" ", raw)
    text = html.unescape(without_tags)
    return _SPACE.sub(" ", unicodedata.normalize("NFC", text)).strip()


def clean_summary(raw: str) -> str:
    """`clean_text`, cut to NEWS_SUMMARY_MAX_CHARS at a word boundary."""
    text = clean_text(raw)
    if len(text) <= NEWS_SUMMARY_MAX_CHARS:
        return text
    cut = text[:NEWS_SUMMARY_MAX_CHARS]
    boundary = cut.rfind(" ")
    if boundary > 0:
        cut = cut[:boundary]
    return cut.rstrip() + ELLIPSIS


def title_key(title: str) -> str:
    """Key for the 24 h duplicate rule (BR-151): case, punctuation and spacing ignored."""
    text = clean_text(title).casefold()
    return _SPACE.sub(" ", _PUNCTUATION.sub(" ", text)).strip()

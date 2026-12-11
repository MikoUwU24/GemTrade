from gemtrade_data.news.normalize import (
    NEWS_SUMMARY_MAX_CHARS,
    clean_summary,
    clean_text,
    title_key,
)


def test_clean_text_strips_tags_unescapes_entities_and_collapses_spaces() -> None:
    assert clean_text("<p>Cổ phiếu <b>FPT</b> &amp;\n  HPG</p>") == "Cổ phiếu FPT & HPG"


def test_clean_summary_truncates_at_a_word_boundary_with_an_ellipsis() -> None:
    long_text = "lãi " * 200
    summary = clean_summary(long_text)
    assert summary.endswith("…")
    assert len(summary) <= NEWS_SUMMARY_MAX_CHARS + 1
    assert not summary[:-1].endswith(" ")


def test_clean_summary_keeps_short_text_unchanged() -> None:
    assert clean_summary("Tóm tắt ngắn.") == "Tóm tắt ngắn."


def test_title_key_ignores_case_punctuation_and_spacing() -> None:
    assert title_key("FPT: Lãi quý III tăng 20%!") == title_key("fpt  lãi quý iii tăng 20%")
    assert title_key("FPT lãi") != title_key("FPT lỗ")

from gemtrade_data.news.tagging import tag_symbols

KNOWN = frozenset({"FPT", "HPG", "VND", "VCB"})
EXCLUDED = frozenset({"VND"})


def test_tags_known_uppercase_tickers_and_skips_excluded_words() -> None:
    text = "FPT và HPG tăng mạnh, VND mất giá so với USD"
    assert tag_symbols(text, known=KNOWN, excluded=EXCLUDED) == ["FPT", "HPG"]


def test_needs_a_standalone_token() -> None:
    assert tag_symbols("FPTS và AFPT tăng", known=KNOWN, excluded=EXCLUDED) == []
    assert tag_symbols("Mã FPT.", known=KNOWN, excluded=EXCLUDED) == ["FPT"]
    assert tag_symbols("(VCB) chia cổ tức", known=KNOWN, excluded=EXCLUDED) == ["VCB"]


def test_ignores_lower_case_unknown_and_vietnamese_word_parts() -> None:
    assert tag_symbols("fpt và GDP", known=KNOWN, excluded=EXCLUDED) == []
    assert tag_symbols("ĐFPT", known=KNOWN, excluded=EXCLUDED) == []


def test_returns_each_symbol_once_sorted() -> None:
    assert tag_symbols("VCB, FPT, VCB", known=KNOWN, excluded=EXCLUDED) == ["FPT", "VCB"]

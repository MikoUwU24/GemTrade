import math

from gemtrade_data.contracts._generated import Session, Side, Tick
from gemtrade_data.realtime.quote_book import BookLevels, PriceLimits, QuoteBook

T0 = 1_795_000_000_000


def _tick(ts: int, px: int, vol: int, sym: str = "FPT") -> Tick:
    return Tick(v=1, src="test", sym=sym, ts=ts, px=px, vol=vol, side=Side.B)


def _book(limits: dict[str, PriceLimits] | None = None) -> QuoteBook:
    book = QuoteBook(session_of=lambda sym: Session.CONT)
    book.start_day(limits or {"FPT": PriceLimits(ref=124100, ceil=132787, floor=115413)})
    return book


def test_quote_accumulates_volume_and_tracks_range() -> None:
    book = _book()
    book.apply(_tick(T0, 125000, 100))
    book.apply(_tick(T0 + 1, 126000, 50))
    quote = book.apply(_tick(T0 + 2, 124500, 25))
    assert (quote.px, quote.open, quote.high, quote.low, quote.vol) == (
        124500,
        125000,
        126000,
        124500,
        175,
    )
    assert (quote.ref, quote.ceil, quote.floor) == (124100, 132787, 115413)
    assert quote.ts == T0 + 2
    assert quote.session == Session.CONT
    assert quote.bid == []
    assert quote.ask == []


def test_change_is_price_minus_reference_with_two_decimal_percent() -> None:
    quote = _book().apply(_tick(T0, 125300, 1))
    assert quote.chg == 1200
    assert quote.chgPct == 0.97


def test_missing_reference_gives_zero_change_and_finite_percent() -> None:
    quote = _book({}).apply(_tick(T0, 125300, 1, sym="NEW"))
    assert (quote.ref, quote.ceil, quote.floor, quote.chg) == (0, 0, 0, 0)
    assert quote.chgPct == 0.0
    assert math.isfinite(quote.chgPct)


def test_new_day_resets_cumulative_state() -> None:
    book = _book()
    book.apply(_tick(T0, 125000, 100))
    book.start_day({"FPT": PriceLimits(ref=125000, ceil=133750, floor=116250)})
    quote = book.apply(_tick(T0 + 86_400_000, 126000, 7))
    assert (quote.vol, quote.open, quote.ref) == (7, 126000, 125000)


def test_restored_quote_continues_cumulative_volume() -> None:
    book = _book()
    restored = book.apply(_tick(T0, 125000, 100))
    fresh = _book()
    fresh.restore(restored)
    assert fresh.apply(_tick(T0 + 5, 125100, 1)).vol == 101


def test_book_levels_update_bid_and_ask() -> None:
    book = _book()
    book.apply(_tick(T0, 125000, 100))
    quote = book.apply_book(BookLevels(sym="FPT", bid=((124900, 10),), ask=((125100, 20),)))
    assert quote is not None
    assert quote.model_dump(mode="json")["bid"] == [[124900, 10]]
    assert quote.model_dump(mode="json")["ask"] == [[125100, 20]]


def test_book_for_symbol_without_trade_is_ignored() -> None:
    assert _book().apply_book(BookLevels(sym="FPT", bid=(), ask=())) is None


def test_out_of_order_tick_adds_volume_but_keeps_newest_price() -> None:
    book = _book()
    book.apply(_tick(T0 + 1_000, 125000, 10))
    quote = book.apply(_tick(T0, 120000, 5))
    assert (quote.px, quote.ts, quote.chg) == (125000, T0 + 1_000, 900)
    assert (quote.vol, quote.low) == (15, 120000)


def test_opening_quote_uses_reference_and_zero_activity() -> None:
    quote = _book().opening_quote("FPT", ts=T0)
    assert (quote.px, quote.ref, quote.ceil, quote.floor) == (124100, 124100, 132787, 115413)
    assert (quote.open, quote.high, quote.low, quote.vol, quote.chg) == (0, 0, 0, 0, 0)

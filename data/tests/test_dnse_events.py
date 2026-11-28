import json
from datetime import date
from pathlib import Path

from gemtrade_data.adapters.dnse_events import parse_dnse_events

FIXTURE = (
    Path(__file__).parent
    / "fixtures"
    / "corporate_events"
    / "dnse"
    / "market_corporate_actions.json"
)


def test_parse_dnse_events_maps_dividends_and_skips_other_events() -> None:
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    observations, skipped = parse_dnse_events(payload)
    assert skipped > 0
    psl = next(o for o in observations if o.symbol == "PSL")
    assert psl.source == "dnse"
    assert psl.kind == "cash_dividend"
    assert psl.cash_per_share == 500
    assert psl.ex_date == date(2026, 11, 30)
    assert psl.record_date == date(2026, 12, 1)
    assert psl.payment_date == date(2026, 12, 24)

    bqp = next(o for o in observations if o.symbol == "BQP")
    assert bqp.kind == "stock_dividend"
    assert bqp.ratio_numerator == 7
    assert bqp.ratio_denominator == 100

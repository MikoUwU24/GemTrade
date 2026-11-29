import json
import logging
from datetime import date
from pathlib import Path

import httpx
import pytest

from gemtrade_data.adapters.dnse_client import DnseClient, DnseClientConfig
from gemtrade_data.adapters.dnse_events import DnseEvents, parse_dnse_events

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


def test_dnse_events_logs_and_keeps_the_count_of_unparsed_rows(
    caplog: pytest.LogCaptureFixture,
) -> None:
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    _, expected_skipped = parse_dnse_events(payload)
    client = DnseClient(
        DnseClientConfig("https://dnse.test", "k", "s"),
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=payload)),
    )
    events = DnseEvents(client)
    with caplog.at_level(logging.WARNING, logger="gemtrade_data.adapters.dnse_events"):
        events.fetch([], date(2026, 1, 1))
    assert events.last_skipped == expected_skipped
    assert f"dnse_events skipped={expected_skipped} unparsed rows" in caplog.text

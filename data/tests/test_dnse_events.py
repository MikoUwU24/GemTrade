import json
import logging
from collections import Counter
from datetime import date
from pathlib import Path

import httpx
import pytest

from gemtrade_data.adapters.corporate_events import build_observation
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


def test_fixture_breakdown_of_parsed_and_out_of_scope_skipped_shapes() -> None:
    """Lock the exact 52-row live DNSE fixture breakdown (20 parsed + 32 out-of-scope skipped)."""
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    rows = payload["corporateActions"]
    observations, skipped = parse_dnse_events(payload)

    assert len(rows) == 52
    assert len(observations) == 20
    assert skipped == 32
    assert Counter(obs.kind for obs in observations) == {
        "cash_dividend": 17,
        "stock_dividend": 2,
        "bonus_shares": 1,
    }

    skipped_by_name: Counter[str] = Counter()
    for item in rows:
        obs = build_observation(
            source="dnse",
            symbol=item.get("symbol"),
            title=item.get("name"),
            ex_date_raw=item.get("exDate"),
            record_date_raw=item.get("recordDate"),
            payment_date_raw=item.get("processDate"),
            description=item.get("description"),
            raw=dict(item),
        )
        if obs is None:
            skipped_by_name[str(item.get("name"))] += 1

    assert skipped_by_name == {
        "Lấy ý kiến CĐ bằng văn bản": 18,
        "Họp ĐHCĐ bất thường": 8,
        "Họp ĐHCĐ thường niên": 4,
        "Phát hành thêm": 2,
    }

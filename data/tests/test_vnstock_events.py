import builtins
import json
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from gemtrade_data.adapters.base import SourceUnavailable
from gemtrade_data.adapters.vnstock_events import (
    VnstockEvents,
    parse_vnstock_events,
)

FIXTURE = (
    Path(__file__).parent
    / "fixtures"
    / "corporate_events"
    / "vnstock"
    / "dnse_corporate_actions.json"
)


def test_vnstock_cash_dividend_row_maps_to_observation() -> None:
    rows = json.loads(FIXTURE.read_text(encoding="utf-8"))
    observations, skipped = parse_vnstock_events(rows)
    amy = next(o for o in observations if o.symbol == "AMY")
    assert amy.source == "vnstock"
    assert amy.kind == "cash_dividend"
    assert amy.cash_per_share == 2000
    assert amy.ex_date == date(2026, 12, 8)
    assert amy.raw["symbol"] == "AMY"
    assert skipped > 0


def test_vnstock_percentage_of_par_becomes_vnd() -> None:
    observations, skipped = parse_vnstock_events(
        [
            {
                "symbol": "FPT",
                "event_title": "Trả cổ tức bằng tiền mặt",
                "ex_date": "2026-11-30",
                "record_date": "2026-12-01",
                "event_description": "Trả cổ tức năm 2026 bằng tiền 10%",
            }
        ]
    )
    assert skipped == 0
    assert len(observations) == 1
    assert observations[0].cash_per_share == 1000


def test_vnstock_stock_ratio_is_reduced() -> None:
    observations, _ = parse_vnstock_events(
        [
            {
                "symbol": "DXP",
                "event_title": "Trả cổ tức bằng cổ phiếu",
                "ex_date": "2026-11-30",
                "record_date": "2026-12-01",
                "event_description": "Trả cổ tức bằng cổ phiếu tỷ lệ 100:15",
            }
        ]
    )
    assert len(observations) == 1
    assert observations[0].ratio_numerator == 3
    assert observations[0].ratio_denominator == 20


def test_unknown_event_type_is_skipped_and_counted() -> None:
    observations, skipped = parse_vnstock_events(
        [
            {
                "symbol": "MSR",
                "event_title": "Lấy ý kiến CĐ bằng văn bản",
                "ex_date": "2026-11-30",
                "record_date": "2026-12-01",
                "event_description": "Lấy ý kiến cổ đông",
            }
        ]
    )
    assert observations == []
    assert skipped == 1


def test_missing_vnstock_package_raises_source_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_import = builtins.__import__

    def fake_import(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "vnstock" or name.startswith("vnstock."):
            raise ImportError("No module named 'vnstock'")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    with pytest.raises(SourceUnavailable, match=r"gemtrade-data\[events\]"):
        VnstockEvents().fetch(["FPT"], date(2026, 11, 1))


@pytest.mark.live
def test_vnstock_live_returns_fpt_events() -> None:
    rows = VnstockEvents().fetch(["FPT"], date(2026, 1, 1))
    assert isinstance(rows, list)

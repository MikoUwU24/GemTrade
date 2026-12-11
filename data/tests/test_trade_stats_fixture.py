import datetime as dt
import json
from pathlib import Path

import pytest

from gemtrade_data.backtest.engine import _build_metrics
from gemtrade_data.contracts._generated import (
    BacktestEquityPoint,
    BacktestExitReason,
    BacktestTrade,
)

FIXTURES = (
    Path(__file__).resolve().parents[2] / "packages" / "contracts" / "fixtures" / "trade-stats"
)
ENTRY = dt.date(2030, 1, 7)
EXIT = dt.date(2030, 1, 8)


@pytest.mark.parametrize("path", sorted(FIXTURES.glob("*.json")), ids=lambda path: path.stem)
def test_backtest_metrics_match_journal_fixture(path: Path) -> None:
    fixture = json.loads(path.read_text(encoding="utf-8"))
    trades = [
        BacktestTrade(
            symbol=row["symbol"],
            entryDate=ENTRY,
            exitDate=EXIT,
            entryPrice=44500.0,
            exitPrice=44500.0,
            quantity=100,
            pnl=float(row["pnl"]),
            pnlPct=0.0,
            fee=0.0,
            tax=0.0,
            exitReason=BacktestExitReason.signal,
        )
        for row in fixture["trips"]
    ]
    equity = [
        BacktestEquityPoint(date=date, equity=1_000_000.0, benchmark=None) for date in (ENTRY, EXIT)
    ]
    actual = _build_metrics(equity, trades, [])
    expected = fixture["expected"]
    assert actual.tradeCount == expected["tradeCount"]
    assert actual.winRate is not None
    assert actual.winRate.root == pytest.approx(expected["winRate"], rel=0.0, abs=1e-12)
    assert actual.avgTradePnl == pytest.approx(expected["averagePnl"], rel=0.0, abs=1e-12)

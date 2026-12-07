"""Unit tests for Task E3 backtest engine, costs, data loader, and signals."""

from __future__ import annotations

import datetime
import json
import time
from pathlib import Path

import polars as pl
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from gemtrade_data.alerts.evaluator import evaluate_condition
from gemtrade_data.alerts.indicator_bank import IndicatorBank
from gemtrade_data.alerts.model import BarInput
from gemtrade_data.backtest.costs import CostModel
from gemtrade_data.backtest.data import load_bars
from gemtrade_data.backtest.engine import run_backtest
from gemtrade_data.backtest.metrics import BenchmarkPoint
from gemtrade_data.backtest.signals import evaluate_signals
from gemtrade_data.contracts._generated import (
    BacktestExitReason,
    BacktestSpec,
    Clause,
    Condition,
)
from gemtrade_data.jobs.gold_parquet import INSTRUMENTS_SCHEMA, OHLCV_1D_SCHEMA

REPO_ROOT = Path(__file__).resolve().parents[2]
SEED_PATH = REPO_ROOT / "packages" / "contracts" / "market-rules" / "seed.json"
FEES_FIXTURE_PATH = REPO_ROOT / "packages" / "contracts" / "fixtures" / "rules" / "fees.json"


def _trading_dates(
    count: int, start: datetime.date = datetime.date(2030, 1, 2)
) -> list[datetime.date]:
    days: list[datetime.date] = []
    cur = start
    while len(days) < count:
        if cur.weekday() < 5:
            days.append(cur)
        cur += datetime.timedelta(days=1)
    return days


def _clause(data: dict[str, object]) -> Clause:
    return Clause.model_validate(data)


def _spec(
    *,
    from_date: datetime.date,
    to_date: datetime.date,
    entry: list[dict[str, object]],
    exit_clauses: list[dict[str, object]] | None = None,
    take_profit_pct: float | None = None,
    stop_loss_pct: float | None = None,
    max_hold_days: int | None = None,
    position_pct_nav: float = 0.5,
    max_positions: int = 10,
    initial_cash: float = 100_000_000.0,
) -> BacktestSpec:
    return BacktestSpec.model_validate(
        {
            "universe": {"kind": "symbol", "symbol": "AAA"},
            "from": from_date.isoformat(),
            "to": to_date.isoformat(),
            "timeframe": "1D",
            "entry": entry,
            "exit": exit_clauses or [],
            "takeProfitPct": take_profit_pct,
            "stopLossPct": stop_loss_pct,
            "maxHoldDays": max_hold_days,
            "positionPctNav": position_pct_nav,
            "maxPositions": max_positions,
            "initialCash": initial_cash,
            "benchmark": "VNINDEX",
        }
    )


def _bars_df(
    rows: list[tuple[str, datetime.date, float, float, float, float, int, int, str, str]],
) -> pl.DataFrame:
    return pl.DataFrame(
        {
            "symbol": [r[0] for r in rows],
            "date": [r[1] for r in rows],
            "open": [r[2] for r in rows],
            "high": [r[3] for r in rows],
            "low": [r[4] for r in rows],
            "close": [r[5] for r in rows],
            "volume": [r[6] for r in rows],
            "price_scale": [r[7] for r in rows],
            "exchange": [r[8] for r in rows],
            "kind": [r[9] for r in rows],
        },
        schema={
            "symbol": pl.String,
            "date": pl.Date,
            "open": pl.Float64,
            "high": pl.Float64,
            "low": pl.Float64,
            "close": pl.Float64,
            "volume": pl.Int64,
            "price_scale": pl.Int16,
            "exchange": pl.String,
            "kind": pl.String,
        },
    )


def _default_costs() -> CostModel:
    return CostModel(trade_fee_bps=15, sell_tax_bps=10)


def test_cost_model_matches_ts_golden_fee_fixture() -> None:
    seed = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    fee_rule = next(item for item in seed if item["scope"] == "FEES")
    costs = CostModel.from_rule_set(fee_rule["params"])

    fixture = json.loads(FEES_FIXTURE_PATH.read_text(encoding="utf-8"))
    checked = 0
    for case in fixture["cases"]:
        inp = case["input"]
        if inp["op"] == "fee":
            assert costs.trade_fee(inp["value"]) == case["expected"], case["name"]
            checked += 1
        elif inp["op"] == "tax":
            assert costs.sell_tax(inp["value"]) == case["expected"], case["name"]
            checked += 1
    assert checked >= 4


def test_load_bars_reads_duckdb_parquet_scales_and_warmup(tmp_path: Path) -> None:
    year_2029 = tmp_path / "ohlcv_1d" / "year=2029"
    year_2030 = tmp_path / "ohlcv_1d" / "year=2030"
    year_2029.mkdir(parents=True)
    year_2030.mkdir(parents=True)

    pq.write_table(
        pa.table(
            {
                "symbol": ["AAA", "AAA", "BBB"],
                "date": [
                    datetime.date(2029, 12, 27),
                    datetime.date(2029, 12, 28),
                    datetime.date(2029, 12, 28),
                ],
                "open": [10000, 10200, 20000],
                "high": [10500, 10600, 20500],
                "low": [9900, 10100, 19800],
                "close": [10200, 10500, 20100],
                "volume": [1000, 1200, 500],
                "price_scale": [0, 0, 2],
            },
            schema=OHLCV_1D_SCHEMA,
        ),
        year_2029 / "part.parquet",
    )
    pq.write_table(
        pa.table(
            {
                "symbol": ["AAA", "BBB"],
                "date": [datetime.date(2030, 1, 2), datetime.date(2030, 1, 2)],
                "open": [10600, 20200],
                "high": [10800, 20400],
                "low": [10400, 20000],
                "close": [10700, 20300],
                "volume": [1500, 600],
                "price_scale": [0, 2],
            },
            schema=OHLCV_1D_SCHEMA,
        ),
        year_2030 / "part.parquet",
    )
    pq.write_table(
        pa.table(
            {
                "symbol": ["AAA", "BBB"],
                "exchange": ["HOSE", "HNX"],
                "kind": ["stock", "etf"],
                "price_scale": [0, 2],
                "status": ["listed", "listed"],
            },
            schema=INSTRUMENTS_SCHEMA,
        ),
        tmp_path / "instruments.parquet",
    )

    df = load_bars(
        f"file://{tmp_path}",
        ["AAA", "BBB"],
        datetime.date(2030, 1, 2),
        datetime.date(2030, 1, 5),
        warmup_days=1,
    )
    aaa = df.filter(pl.col("symbol") == "AAA")
    bbb = df.filter(pl.col("symbol") == "BBB")
    assert aaa["date"].to_list() == [datetime.date(2029, 12, 28), datetime.date(2030, 1, 2)]
    assert aaa["close"].to_list() == [10500.0, 10700.0]
    assert aaa["exchange"].to_list() == ["HOSE", "HOSE"]
    assert bbb["close"].to_list() == [201.0, 203.0]
    assert bbb["exchange"].to_list() == ["HNX", "HNX"]


def test_evaluate_signals_matches_alert_evaluator_crosses() -> None:
    dates = _trading_dates(10)
    closes = [100.0, 100.0, 100.0, 98.0, 99.0, 104.0, 106.0, 101.0, 95.0, 94.0]
    rows = [
        ("AAA", d, c, c + 1.0, c - 1.0, c, 1000, 0, "HOSE", "stock")
        for d, c in zip(dates, closes, strict=True)
    ]
    bars = _bars_df(rows)
    clause = _clause(
        {
            "left": {"kind": "price"},
            "op": "crosses_above",
            "right": {"kind": "indicator", "params": {"id": "sma", "n": 3}},
        }
    )

    vec = evaluate_signals(bars, [clause], mode="all").to_list()

    # Compare bar-by-bar with alerts/evaluator.py
    cond = Condition(all=[clause])
    bank = IndicatorBank()
    bank.register(clause.right.root.params)  # type: ignore[union-attr]
    expected: list[bool] = []
    prev_bar: BarInput | None = None
    for idx, c in enumerate(closes):
        bar = BarInput(
            start_ms=idx * 86_400_000,
            open=int(c),
            high=int(c + 1),
            low=int(c - 1),
            close=int(c),
            volume=1000,
            reference=int(closes[idx - 1]) if idx > 0 else None,
        )
        bank.push(bar)
        expected.append(evaluate_condition(cond, bank, bar, prev_bar))
        prev_bar = bar

    assert vec == expected
    assert any(vec)


def test_t_plus_2_prevents_early_sell_until_two_sessions_held() -> None:
    dates = _trading_dates(6)
    # Day 0: entry signal fires (close > 100) -> buys at Day 1 open (10_000)
    # Day 1: exit signal fires (close < 9_500) -> Day 2 is only T+1, CANNOT sell
    # Day 2: exit signal still fires -> Day 3 is T+2, SELLS at Day 3 open
    rows = [
        ("AAA", dates[0], 10_000.0, 10_200.0, 9_900.0, 10_100.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[1], 10_000.0, 10_000.0, 9_400.0, 9_400.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[2], 9_400.0, 9_500.0, 9_300.0, 9_400.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[3], 9_600.0, 9_700.0, 9_500.0, 9_600.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[4], 9_600.0, 9_700.0, 9_500.0, 9_600.0, 1000, 0, "HOSE", "stock"),
    ]
    spec = _spec(
        from_date=dates[0],
        to_date=dates[4],
        entry=[{"left": {"kind": "price"}, "op": ">", "right": {"kind": "const", "value": 10_050}}],
        exit_clauses=[
            {"left": {"kind": "price"}, "op": "<", "right": {"kind": "const", "value": 9_500}}
        ],
    )
    result = run_backtest(spec, _bars_df(rows), _default_costs(), [])
    assert len(result.trades) == 1
    trade = result.trades[0]
    assert trade.entryDate == dates[1]
    assert trade.exitDate == dates[3]
    assert trade.exitPrice == 9_600.0
    assert trade.exitReason == BacktestExitReason.signal


def test_exit_blocked_by_t_plus_2_is_kept_until_it_can_execute() -> None:
    dates = _trading_dates(6)
    # Day 0: entry signal -> buys Day 1 open (10_000)
    # Day 1: exit condition true ONLY today (close 9_400 < 9_500) -> Day 2 is T+1, cannot sell
    # Day 2+: price recovers, exit condition false again; the pending exit must still sell on Day 3
    rows = [
        ("AAA", dates[0], 10_000.0, 10_200.0, 9_900.0, 10_100.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[1], 10_000.0, 10_000.0, 9_400.0, 9_400.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[2], 9_600.0, 9_900.0, 9_600.0, 9_900.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[3], 9_900.0, 10_000.0, 9_800.0, 10_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[4], 10_000.0, 10_000.0, 9_900.0, 10_000.0, 1000, 0, "HOSE", "stock"),
    ]
    spec = _spec(
        from_date=dates[0],
        to_date=dates[4],
        entry=[{"left": {"kind": "price"}, "op": ">", "right": {"kind": "const", "value": 10_050}}],
        exit_clauses=[
            {"left": {"kind": "price"}, "op": "<", "right": {"kind": "const", "value": 9_500}}
        ],
    )
    result = run_backtest(spec, _bars_df(rows), _default_costs(), [])
    assert len(result.trades) == 1
    trade = result.trades[0]
    assert trade.entryDate == dates[1]
    assert trade.exitDate == dates[3]
    assert trade.exitPrice == 9_900.0
    assert trade.exitReason == BacktestExitReason.signal


def test_ceiling_blocks_buy_and_retries_next_session() -> None:
    dates = _trading_dates(6)
    # Day 0: close 10_000 -> HOSE 7% ceil = 10_700. Entry signal fires.
    # Day 1: open = 10_700 (at ceiling!) -> CANNOT buy. Close = 10_700 (ceil 11_449). Signal fires.
    # Day 2: open = 10_800 (< 11_449) -> BUYS at 10_800!
    rows = [
        ("AAA", dates[0], 10_000.0, 10_000.0, 10_000.0, 10_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[1], 10_700.0, 10_700.0, 10_700.0, 10_700.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[2], 10_800.0, 10_900.0, 10_700.0, 10_800.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[3], 10_800.0, 10_900.0, 10_700.0, 10_800.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[4], 10_900.0, 11_000.0, 10_800.0, 10_900.0, 1000, 0, "HOSE", "stock"),
    ]
    spec = _spec(
        from_date=dates[0],
        to_date=dates[4],
        entry=[
            {"left": {"kind": "price"}, "op": ">=", "right": {"kind": "const", "value": 10_000}}
        ],
        max_hold_days=2,
    )
    result = run_backtest(spec, _bars_df(rows), _default_costs(), [])
    assert len(result.trades) == 1
    assert result.trades[0].entryDate == dates[2]
    assert result.trades[0].entryPrice == 10_800.0


def test_floor_blocks_sell_and_retries_next_session() -> None:
    dates = _trading_dates(7)
    # Day 0: entry signal -> buys Day 1 open 10_000
    # Day 2: close 10_000 (HOSE floor = 9_300), exit signal fires
    # Day 3 (T+2): open = 9_300 (at floor!) -> CANNOT sell! Close = 9_300 (floor = 8_649)
    # Day 4 (T+3): open = 9_000 (> 8_649) -> SELLS at 9_000!
    rows = [
        ("AAA", dates[0], 10_000.0, 10_000.0, 10_000.0, 10_500.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[1], 10_000.0, 10_100.0, 9_900.0, 10_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[2], 10_000.0, 10_100.0, 9_900.0, 10_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[3], 9_300.0, 9_300.0, 9_300.0, 9_300.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[4], 9_000.0, 9_100.0, 8_900.0, 9_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[5], 9_000.0, 9_100.0, 8_900.0, 9_000.0, 1000, 0, "HOSE", "stock"),
    ]
    spec = _spec(
        from_date=dates[0],
        to_date=dates[5],
        entry=[{"left": {"kind": "price"}, "op": ">", "right": {"kind": "const", "value": 10_400}}],
        exit_clauses=[
            {"left": {"kind": "price"}, "op": "<=", "right": {"kind": "const", "value": 10_000}}
        ],
    )
    result = run_backtest(spec, _bars_df(rows), _default_costs(), [])
    assert len(result.trades) == 1
    assert result.trades[0].exitDate == dates[4]
    assert result.trades[0].exitPrice == 9_000.0


def test_lot_rounding_fees_tax_and_max_positions() -> None:
    dates = _trading_dates(6)
    # Initial cash = 10_000_000, positionPctNav = 0.25 -> budget = 2_500_000
    # At price 12_000 -> 2_500_000 / 12_000 = 208.33 -> rounds down to 200 shares
    # 3 symbols trigger entry, maxPositions = 2 -> only 2 symbols (AAA, BBB) bought
    rows = []
    for sym in ("AAA", "BBB", "CCC"):
        rows.extend(
            [
                (sym, dates[0], 12_000.0, 12_000.0, 12_000.0, 12_000.0, 1000, 0, "HOSE", "stock"),
                (sym, dates[1], 12_000.0, 12_100.0, 11_900.0, 12_000.0, 1000, 0, "HOSE", "stock"),
                (sym, dates[2], 12_000.0, 12_100.0, 11_900.0, 12_000.0, 1000, 0, "HOSE", "stock"),
                (sym, dates[3], 13_000.0, 13_100.0, 12_900.0, 13_000.0, 1000, 0, "HOSE", "stock"),
                (sym, dates[4], 13_000.0, 13_100.0, 12_900.0, 13_000.0, 1000, 0, "HOSE", "stock"),
            ]
        )
    spec = _spec(
        from_date=dates[0],
        to_date=dates[4],
        entry=[{"left": {"kind": "price"}, "op": "==", "right": {"kind": "const", "value": 12_000}}]
        if False
        else [{"left": {"kind": "price"}, "op": "<=", "right": {"kind": "const", "value": 12_000}}],
        max_hold_days=2,
        position_pct_nav=0.25,
        max_positions=2,
        initial_cash=10_000_000.0,
    )
    costs = _default_costs()
    result = run_backtest(spec, _bars_df(rows), costs, [])
    assert len(result.trades) == 2
    assert {t.symbol for t in result.trades} == {"AAA", "BBB"}
    for trade in result.trades:
        assert trade.quantity == 200
        entry_gross = 200 * 12_000
        exit_gross = 200 * 13_000
        expected_fee = costs.trade_fee(entry_gross) + costs.trade_fee(exit_gross)
        expected_tax = costs.sell_tax(exit_gross)
        assert trade.fee == expected_fee
        assert trade.tax == expected_tax
        assert trade.pnl == (exit_gross - entry_gross) - expected_fee - expected_tax


def test_take_profit_stop_loss_and_max_hold_reasons() -> None:
    dates = _trading_dates(7)

    # 1. Take profit (+10%)
    tp_rows = [
        ("AAA", dates[0], 10_000.0, 10_000.0, 10_000.0, 10_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[1], 10_000.0, 10_200.0, 9_900.0, 10_200.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[2], 10_500.0, 11_100.0, 10_400.0, 11_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[3], 11_200.0, 11_300.0, 11_100.0, 11_200.0, 1000, 0, "HOSE", "stock"),
    ]
    tp_spec = _spec(
        from_date=dates[0],
        to_date=dates[3],
        entry=[
            {"left": {"kind": "price"}, "op": "<=", "right": {"kind": "const", "value": 10_000}}
        ],
        take_profit_pct=0.10,
    )
    tp_res = run_backtest(tp_spec, _bars_df(tp_rows), _default_costs(), [])
    assert len(tp_res.trades) == 1
    assert tp_res.trades[0].exitReason == BacktestExitReason.take_profit
    assert tp_res.trades[0].exitDate == dates[3]

    # 2. Stop loss (-5%)
    sl_rows = [
        ("AAA", dates[0], 10_000.0, 10_000.0, 10_000.0, 10_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[1], 10_000.0, 10_000.0, 9_800.0, 9_800.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[2], 9_700.0, 9_700.0, 9_400.0, 9_400.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[3], 9_500.0, 9_600.0, 9_400.0, 9_500.0, 1000, 0, "HOSE", "stock"),
    ]
    sl_spec = _spec(
        from_date=dates[0],
        to_date=dates[3],
        entry=[
            {"left": {"kind": "price"}, "op": ">=", "right": {"kind": "const", "value": 10_000}}
        ],
        stop_loss_pct=0.05,
    )
    sl_res = run_backtest(sl_spec, _bars_df(sl_rows), _default_costs(), [])
    assert len(sl_res.trades) == 1
    assert sl_res.trades[0].exitReason == BacktestExitReason.stop_loss
    assert sl_res.trades[0].exitDate == dates[3]

    # 3. Max hold (3 sessions)
    mh_rows = [
        ("AAA", dates[0], 10_000.0, 10_000.0, 10_000.0, 10_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[1], 10_000.0, 10_000.0, 10_000.0, 10_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[2], 10_000.0, 10_000.0, 10_000.0, 10_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[3], 10_000.0, 10_000.0, 10_000.0, 10_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[4], 10_100.0, 10_100.0, 10_100.0, 10_100.0, 1000, 0, "HOSE", "stock"),
    ]
    mh_spec = _spec(
        from_date=dates[0],
        to_date=dates[4],
        entry=[
            {"left": {"kind": "price"}, "op": "<=", "right": {"kind": "const", "value": 10_000}}
        ],
        max_hold_days=3,
    )
    mh_res = run_backtest(mh_spec, _bars_df(mh_rows), _default_costs(), [])
    assert len(mh_res.trades) == 1
    assert mh_res.trades[0].exitReason == BacktestExitReason.max_hold
    assert mh_res.trades[0].exitDate == dates[4]


def test_signal_on_last_trading_day_does_not_execute() -> None:
    dates = _trading_dates(3)
    rows = [
        ("AAA", dates[0], 10_000.0, 10_000.0, 10_000.0, 9_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[1], 9_000.0, 9_000.0, 9_000.0, 9_000.0, 1000, 0, "HOSE", "stock"),
        ("AAA", dates[2], 9_000.0, 11_000.0, 9_000.0, 11_000.0, 1000, 0, "HOSE", "stock"),
    ]
    spec = _spec(
        from_date=dates[0],
        to_date=dates[2],
        entry=[{"left": {"kind": "price"}, "op": ">", "right": {"kind": "const", "value": 10_500}}],
    )
    result = run_backtest(spec, _bars_df(rows), _default_costs(), [])
    assert result.trades == []
    assert result.metrics.tradeCount == 0
    assert result.metrics.winRate is None
    assert result.metrics.avgTradePnl is None
    assert result.equity[-1].equity == pytest.approx(spec.initialCash)


@pytest.mark.slow
def test_performance_100_symbols_2500_sessions_under_10s() -> None:
    n_symbols = 100
    n_days = 2500
    dates = _trading_dates(n_days, start=datetime.date(2016, 1, 4))

    symbols: list[str] = []
    all_dates: list[datetime.date] = []
    opens: list[float] = []
    highs: list[float] = []
    lows: list[float] = []
    closes: list[float] = []
    volumes: list[int] = []

    for s_idx in range(n_symbols):
        sym = f"S{s_idx:03d}"
        price = 20_000.0 + s_idx * 100.0
        for d_idx, d in enumerate(dates):
            delta = ((s_idx * 31 + d_idx * 17) % 11 - 5) * 50.0
            open_p = max(5_000.0, price)
            close_p = max(5_000.0, open_p + delta)
            symbols.append(sym)
            all_dates.append(d)
            opens.append(open_p)
            highs.append(max(open_p, close_p) + 100.0)
            lows.append(max(1_000.0, min(open_p, close_p) - 100.0))
            closes.append(close_p)
            volumes.append(100_000)
            price = close_p

    bars = pl.DataFrame(
        {
            "symbol": symbols,
            "date": all_dates,
            "open": opens,
            "high": highs,
            "low": lows,
            "close": closes,
            "volume": volumes,
            "price_scale": [0] * len(symbols),
            "exchange": ["HOSE"] * len(symbols),
            "kind": ["stock"] * len(symbols),
        },
        schema={
            "symbol": pl.String,
            "date": pl.Date,
            "open": pl.Float64,
            "high": pl.Float64,
            "low": pl.Float64,
            "close": pl.Float64,
            "volume": pl.Int64,
            "price_scale": pl.Int16,
            "exchange": pl.String,
            "kind": pl.String,
        },
    )
    benchmark = [
        BenchmarkPoint(date=d.isoformat(), close=1000.0 + i * 0.1) for i, d in enumerate(dates)
    ]
    spec = _spec(
        from_date=dates[50],
        to_date=dates[-1],
        entry=[
            {
                "left": {"kind": "indicator", "params": {"id": "sma", "n": 10}},
                "op": "crosses_above",
                "right": {"kind": "indicator", "params": {"id": "sma", "n": 30}},
            }
        ],
        exit_clauses=[
            {
                "left": {"kind": "indicator", "params": {"id": "sma", "n": 10}},
                "op": "crosses_below",
                "right": {"kind": "indicator", "params": {"id": "sma", "n": 30}},
            }
        ],
        position_pct_nav=0.1,
        max_positions=10,
        initial_cash=1_000_000_000.0,
    )

    t0 = time.perf_counter()
    result = run_backtest(spec, bars, _default_costs(), benchmark)
    elapsed = time.perf_counter() - t0
    assert elapsed < 10.0, f"Backtest took {elapsed:.2f}s (> 10s budget)"
    assert len(result.equity) == n_days - 50
    assert result.metrics.tradeCount > 0

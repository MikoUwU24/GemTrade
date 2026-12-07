"""Daily event-loop backtest engine (F-17, BR-100..104, BR-140)."""

from __future__ import annotations

import datetime
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

import polars as pl

from gemtrade_data.backtest.costs import CostModel
from gemtrade_data.backtest.metrics import BenchmarkPoint, NavPoint, compute_metrics
from gemtrade_data.backtest.signals import evaluate_signals
from gemtrade_data.contracts._generated import (
    BacktestEquityPoint,
    BacktestExitReason,
    BacktestMetrics,
    BacktestResult,
    BacktestSpec,
    BacktestTrade,
    WinRate,
)
from gemtrade_data.realtime.price_band import price_band

LOT_SIZE = 100
SETTLEMENT_SESSIONS = 2
RISK_FREE_RATE_ANNUAL = 0.05
BACKTEST_DISCLAIMER = (
    "Kết quả quá khứ không đảm bảo kết quả tương lai; mô phỏng không tính trượt giá thực tế và "
    "thanh khoản. Dữ liệu sử dụng giá điều chỉnh (đã phản ánh cổ tức/chia tách), không cộng thêm "
    "cổ tức tiền mặt riêng."
)


class CostProvider(Protocol):
    def for_date(self, trade_date: datetime.date) -> CostModel: ...


@dataclass(frozen=True, slots=True)
class _BarRecord:
    symbol: str
    open: float
    close: float
    price_scale: int
    exchange: str
    kind: str
    entry_signal: bool
    exit_signal: bool


@dataclass(frozen=True, slots=True)
class _OpenPosition:
    symbol: str
    entry_date: datetime.date
    entry_session_idx: int
    entry_price: float
    quantity: int
    entry_fee: int


def _band_limits(
    prev_close: float | None,
    price_scale: int,
    kind: str,
    exchange: str,
) -> tuple[float, float]:
    if prev_close is None or prev_close <= 0.0:
        return (0.0, 0.0)
    scale_factor = float(10**price_scale)
    ref_int = round(prev_close * scale_factor)
    ceil_int, floor_int = price_band(ref_int, kind, exchange)
    return (ceil_int / scale_factor, floor_int / scale_factor)


def _affordable_quantity(budget: float, cash: float, price: float, costs: CostModel) -> int:
    if price <= 0.0 or budget <= 0.0 or cash <= 0.0:
        return 0
    capped = min(budget, cash)
    qty = int(capped // (price * LOT_SIZE)) * LOT_SIZE
    while qty > 0:
        gross = qty * price
        if gross + costs.trade_fee(gross) <= cash + 1e-9:
            return qty
        qty -= LOT_SIZE
    return 0


def _index_bars(
    bars: pl.DataFrame,
    spec: BacktestSpec,
) -> tuple[list[datetime.date], dict[datetime.date, dict[str, _BarRecord]], dict[str, float]]:
    if bars.is_empty():
        return [], {}, {}

    sorted_bars = bars.sort(["symbol", "date"])
    entry_sigs = evaluate_signals(sorted_bars, spec.entry, mode="all")
    exit_sigs = (
        evaluate_signals(sorted_bars, spec.exit, mode="any")
        if spec.exit
        else pl.Series("exit", [False] * sorted_bars.height, dtype=pl.Boolean)
    )

    by_date: dict[datetime.date, dict[str, _BarRecord]] = {}
    warmup_last_close: dict[str, float] = {}

    for sym, bar_date, o, c, scale, exch, kind, entry_s, exit_s in zip(
        sorted_bars["symbol"].to_list(),
        sorted_bars["date"].to_list(),
        sorted_bars["open"].to_list(),
        sorted_bars["close"].to_list(),
        sorted_bars["price_scale"].to_list(),
        sorted_bars["exchange"].to_list(),
        sorted_bars["kind"].to_list(),
        entry_sigs.to_list(),
        exit_sigs.to_list(),
        strict=True,
    ):
        if bar_date < spec.from_:
            warmup_last_close[sym] = float(c)
            continue
        if bar_date > spec.to:
            continue
        day_map = by_date.setdefault(bar_date, {})
        day_map[sym] = _BarRecord(
            symbol=sym,
            open=float(o),
            close=float(c),
            price_scale=int(scale),
            exchange=str(exch),
            kind=str(kind),
            entry_signal=bool(entry_s),
            exit_signal=bool(exit_s),
        )

    return sorted(by_date), by_date, warmup_last_close


def _check_exit_reason(
    pos: _OpenPosition,
    bar: _BarRecord,
    d_idx: int,
    spec: BacktestSpec,
) -> BacktestExitReason | None:
    if spec.stopLossPct is not None and bar.close <= pos.entry_price * (1.0 - spec.stopLossPct):
        return BacktestExitReason.stop_loss
    if spec.takeProfitPct is not None and bar.close >= pos.entry_price * (1.0 + spec.takeProfitPct):
        return BacktestExitReason.take_profit
    if spec.maxHoldDays is not None and (d_idx + 1) - pos.entry_session_idx >= spec.maxHoldDays:
        return BacktestExitReason.max_hold
    if bar.exit_signal:
        return BacktestExitReason.signal
    return None


def _execute_sells(
    pending_sells: dict[str, BacktestExitReason],
    positions: dict[str, _OpenPosition],
    day_bars: dict[str, _BarRecord],
    last_close: dict[str, float],
    d_idx: int,
    current_date: datetime.date,
    day_costs: CostModel,
) -> tuple[float, list[BacktestTrade]]:
    proceeds = 0.0
    closed: list[BacktestTrade] = []
    for sym in sorted(pending_sells):
        pos = positions.get(sym)
        bar = day_bars.get(sym)
        if pos is None or bar is None or bar.open <= 0.0:
            continue
        if d_idx - pos.entry_session_idx < SETTLEMENT_SESSIONS:
            continue
        _, floor_price = _band_limits(last_close.get(sym), bar.price_scale, bar.kind, bar.exchange)
        if floor_price > 0.0 and bar.open <= floor_price:
            continue

        gross = bar.open * pos.quantity
        exit_fee = day_costs.trade_fee(gross)
        tax = day_costs.sell_tax(gross)
        entry_cost = pos.entry_price * pos.quantity
        net_pnl = (gross - entry_cost) - pos.entry_fee - exit_fee - tax
        cost_basis = entry_cost + pos.entry_fee
        proceeds += gross - exit_fee - tax
        closed.append(
            BacktestTrade(
                symbol=sym,
                entryDate=pos.entry_date,
                exitDate=current_date,
                entryPrice=pos.entry_price,
                exitPrice=bar.open,
                quantity=pos.quantity,
                pnl=net_pnl,
                pnlPct=net_pnl / cost_basis if cost_basis > 0.0 else 0.0,
                fee=float(pos.entry_fee + exit_fee),
                tax=float(tax),
                exitReason=pending_sells[sym],
            )
        )
        del positions[sym]
    return proceeds, closed


def _execute_buys(
    pending_buys: list[str],
    positions: dict[str, _OpenPosition],
    day_bars: dict[str, _BarRecord],
    last_close: dict[str, float],
    cash: float,
    d_idx: int,
    current_date: datetime.date,
    spec: BacktestSpec,
    day_costs: CostModel,
) -> float:
    open_nav = cash + sum(
        pos.quantity * (day_bars[sym].open if sym in day_bars else last_close[sym])
        for sym, pos in positions.items()
    )
    target_budget = open_nav * spec.positionPctNav

    for sym in pending_buys:
        if sym in positions or len(positions) >= spec.maxPositions:
            continue
        bar = day_bars.get(sym)
        if bar is None or bar.open <= 0.0:
            continue
        ceil_price, _ = _band_limits(last_close.get(sym), bar.price_scale, bar.kind, bar.exchange)
        if ceil_price > 0.0 and bar.open >= ceil_price:
            continue

        qty = _affordable_quantity(target_budget, cash, bar.open, day_costs)
        if qty <= 0:
            continue
        gross = qty * bar.open
        entry_fee = day_costs.trade_fee(gross)
        cash -= gross + entry_fee
        positions[sym] = _OpenPosition(
            symbol=sym,
            entry_date=current_date,
            entry_session_idx=d_idx,
            entry_price=bar.open,
            quantity=qty,
            entry_fee=entry_fee,
        )
    return cash


def _build_metrics(
    equity_points: Sequence[BacktestEquityPoint],
    trades: Sequence[BacktestTrade],
    benchmark: Sequence[BenchmarkPoint],
) -> BacktestMetrics:
    nav_points = [
        NavPoint(date=pt.date.isoformat(), nav=pt.equity, net_flow=0.0) for pt in equity_points
    ]
    perf = compute_metrics(nav_points, benchmark, RISK_FREE_RATE_ANNUAL)
    trade_count = len(trades)
    if trade_count == 0:
        win_rate: WinRate | None = None
        avg_pnl: float | None = None
    else:
        wins = sum(1 for t in trades if t.pnl > 0.0)
        win_rate = WinRate(wins / trade_count)
        avg_pnl = sum(t.pnl for t in trades) / trade_count

    return BacktestMetrics(
        twr=perf.twr,
        maxDrawdown=perf.max_drawdown,
        volatility=perf.volatility,
        sharpe=perf.sharpe,
        beta=perf.beta,
        alpha=perf.alpha,
        winRate=win_rate,
        avgTradePnl=avg_pnl,
        tradeCount=trade_count,
    )


def run_backtest(
    spec: BacktestSpec,
    bars: pl.DataFrame,
    costs: CostProvider,
    benchmark: Sequence[BenchmarkPoint],
) -> BacktestResult:
    """Run a causal daily event-loop backtest with T+2, price bands, lot 100, fees & tax."""
    trading_dates, by_date, last_close = _index_bars(bars, spec)
    bench_by_date = {datetime.date.fromisoformat(pt.date): pt.close for pt in benchmark}

    cash = float(spec.initialCash)
    positions: dict[str, _OpenPosition] = {}
    trades: list[BacktestTrade] = []
    equity_points: list[BacktestEquityPoint] = []
    pending_buys: list[str] = []
    pending_sells: dict[str, BacktestExitReason] = {}

    for d_idx, current_date in enumerate(trading_dates):
        day_bars = by_date[current_date]
        day_costs = costs.for_date(current_date)

        # 1. Execute yesterday's orders at today's open (sells first to free slots & cash).
        if pending_sells:
            proceeds, closed = _execute_sells(
                pending_sells, positions, day_bars, last_close, d_idx, current_date, day_costs
            )
            cash += proceeds
            trades.extend(closed)

        if pending_buys:
            cash = _execute_buys(
                pending_buys,
                positions,
                day_bars,
                last_close,
                cash,
                d_idx,
                current_date,
                spec,
                day_costs,
            )

        # 2. Mark-to-market at today's close.
        for sym, bar in day_bars.items():
            last_close[sym] = bar.close

        equity = cash + sum(pos.quantity * last_close[sym] for sym, pos in positions.items())
        equity_points.append(
            BacktestEquityPoint(
                date=current_date,
                equity=equity,
                benchmark=bench_by_date.get(current_date),
            )
        )

        # 3. Generate orders for next trading session (no orders on the final day).
        # An exit blocked by T+2, the floor or a missing bar stays pending: a one-day exit
        # condition (e.g. crosses_below) must not be lost just because the sale could not fill.
        pending_buys = []
        pending_sells = {sym: reason for sym, reason in pending_sells.items() if sym in positions}
        if d_idx + 1 >= len(trading_dates):
            continue

        for sym in sorted(positions):
            pos_bar = day_bars.get(sym)
            if pos_bar is None or sym in pending_sells:
                continue
            reason = _check_exit_reason(positions[sym], pos_bar, d_idx, spec)
            if reason is not None:
                pending_sells[sym] = reason

        for sym in sorted(day_bars):
            if sym not in positions and day_bars[sym].entry_signal:
                pending_buys.append(sym)

    return BacktestResult(
        equity=equity_points,
        trades=trades,
        metrics=_build_metrics(equity_points, trades, benchmark),
        disclaimer=BACKTEST_DISCLAIMER,
    )

import type { AccountKind, OpenTrip, OrderSide, RoundTrip, TradeSummary } from "@gemtrade/contracts";

export interface FillForTrip {
  readonly orderId: string;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly quantity: number;
  readonly price: number;
  readonly fee: number;
  readonly tax: number;
  readonly at: string;
  readonly tradingDate: string;
}

interface TripOptions {
  readonly accountKind?: AccountKind;
  readonly sessionsBetween: (from: string, to: string) => number;
  readonly tagsByOrder: ReadonlyMap<string, string>;
}

interface FillSlice {
  readonly quantity: number;
  readonly fee: number;
  readonly tax: number;
}

function proportionalCost(amount: number, quantity: number, total: number): number {
  return Number(BigInt(amount) * BigInt(quantity) / BigInt(total));
}

class ActiveTrip {
  readonly side: OrderSide;
  remainingQuantity = 0;
  private readonly lots: { quantity: number; readonly price: number }[] = [];
  private readonly orders = new Set<string>();
  private head = 0;
  private remainingValue = 0;
  private quantity = 0;
  private entryValue = 0;
  private exitValue = 0;
  private fees = 0;
  private taxes = 0;

  constructor(private readonly opening: FillForTrip) {
    this.side = opening.side;
  }

  addEntry(fill: FillForTrip, { quantity, fee, tax }: FillSlice): void {
    const value = fill.price * quantity;
    this.lots.push({ quantity, price: fill.price });
    this.remainingQuantity += quantity;
    this.remainingValue += value;
    this.quantity += quantity;
    this.entryValue += value;
    this.fees += fee;
    this.taxes += tax;
    this.orders.add(fill.orderId);
  }

  private consume(quantity: number): void {
    let remaining = quantity;
    this.remainingQuantity -= quantity;
    while (remaining > 0) {
      const lot = this.lots[this.head]!;
      const used = Math.min(remaining, lot.quantity);
      lot.quantity -= used;
      remaining -= used;
      this.remainingValue -= used * lot.price;
      if (lot.quantity === 0) this.head += 1;
    }
  }

  closeWithFill(fill: FillForTrip): FillSlice {
    const quantity = Math.min(this.remainingQuantity, fill.quantity);
    const fee = proportionalCost(fill.fee, quantity, fill.quantity);
    const tax = proportionalCost(fill.tax, quantity, fill.quantity);
    this.consume(quantity);
    this.exitValue += fill.price * quantity;
    this.fees += fee;
    this.taxes += tax;
    this.orders.add(fill.orderId);
    return { quantity: fill.quantity - quantity, fee: fill.fee - fee, tax: fill.tax - tax };
  }

  close(fill: FillForTrip, options: TripOptions): RoundTrip {
    const { symbol, at: openedAt, tradingDate } = this.opening;
    const orderIds = [...this.orders];
    const tags = [...new Set(orderIds.map((id) => options.tagsByOrder.get(id)).filter((tag): tag is string => Boolean(tag)))];
    const gross = this.side === "buy" ? this.exitValue - this.entryValue : this.entryValue - this.exitValue;
    return {
      symbol, openedAt, closedAt: fill.at, quantity: this.quantity,
      entryValue: this.entryValue, exitValue: this.exitValue, fees: this.fees, taxes: this.taxes,
      pnl: gross - this.fees - this.taxes, holdingSessions: options.sessionsBetween(tradingDate, fill.tradingDate), orderIds, tags,
    };
  }

  asOpenTrip(): OpenTrip {
    return {
      symbol: this.opening.symbol, openedAt: this.opening.at,
      quantity: this.side === "buy" ? this.remainingQuantity : -this.remainingQuantity,
      entryValue: this.remainingValue, orderIds: [...this.orders],
    };
  }
}
export function buildRoundTrips(fills: readonly FillForTrip[], options: TripOptions): { trips: RoundTrip[]; openTrips: OpenTrip[] } {
  const positions = new Map<string, ActiveTrip>();
  const trips: RoundTrip[] = [];
  for (const fill of fills.toSorted((left, right) => left.at.localeCompare(right.at))) {
    const active = positions.get(fill.symbol);
    if (active?.side === fill.side) {
      active.addEntry(fill, fill);
      continue;
    }
    let entry = { quantity: fill.quantity, fee: fill.fee, tax: fill.tax };
    if (active) {
      entry = active.closeWithFill(fill);
      if (active.remainingQuantity !== 0) continue;
      trips.push(active.close(fill, options));
      positions.delete(fill.symbol);
    }
    if (entry.quantity > 0 && (fill.side === "buy" || options.accountKind === "derivatives")) {
      const next = new ActiveTrip(fill);
      next.addEntry(fill, entry);
      positions.set(fill.symbol, next);
    }
  }
  return { trips, openTrips: [...positions.values()].map((position) => position.asOpenTrip()) };
}

function changeTotal(totals: Map<string, number>, key: string, amount: number): void {
  totals.set(key, (totals.get(key) ?? 0) + amount);
}

function pickExtreme(current: RoundTrip | null, next: RoundTrip, prefer: (pnl: number, currentPnl: number) => boolean): RoundTrip {
  if (current === null || prefer(next.pnl, current.pnl)) return next;
  return current.pnl === next.pnl && next.closedAt < current.closedAt ? next : current;
}

export function summarizeTrades(trips: readonly RoundTrip[]): TradeSummary {
  const tradeCount = trips.length;
  let wins = 0;
  let totalPnl = 0;
  let totalSessions = 0;
  let best: RoundTrip | null = null;
  let worst: RoundTrip | null = null;
  const bySymbol = new Map<string, number>();
  const byTag = new Map<string, number>();
  for (const trip of trips) {
    if (trip.pnl > 0) wins += 1;
    totalPnl += trip.pnl;
    totalSessions += trip.holdingSessions;
    best = pickExtreme(best, trip, (next, current) => next > current);
    worst = pickExtreme(worst, trip, (next, current) => next < current);
    changeTotal(bySymbol, trip.symbol, trip.pnl);
    for (const tag of new Set(trip.tags)) if (tag !== "") changeTotal(byTag, tag, trip.pnl);
  }
  return {
    tradeCount, winRate: tradeCount === 0 ? null : wins / tradeCount,
    averagePnl: tradeCount === 0 ? null : totalPnl / tradeCount,
    best, worst, averageHoldingSessions: tradeCount === 0 ? null : totalSessions / tradeCount,
    pnlBySymbol: Object.fromEntries(bySymbol), pnlByTag: Object.fromEntries(byTag),
  };
}

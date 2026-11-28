const MS_PER_DAY = 86_400_000;
const SATURDAY = 6;
const SUNDAY = 0;
const ISO_DATE_LENGTH = 10;

export interface PendingLot {
  readonly symbol: string;
  readonly availableOn: string;
  readonly quantity: number;
}

export function settlementDate(input: {
  readonly tradeDate: string;
  readonly days: number;
  readonly nonTradingDates: ReadonlySet<string>;
}): string {
  const { tradeDate, days, nonTradingDates } = input;
  let currentMs = Date.parse(`${tradeDate}T00:00:00.000Z`);
  let remaining = days;
  while (remaining > 0) {
    currentMs += MS_PER_DAY;
    const currentDate = new Date(currentMs);
    const weekday = currentDate.getUTCDay();
    const isoDate = currentDate.toISOString().slice(0, ISO_DATE_LENGTH);
    if (weekday !== SATURDAY && weekday !== SUNDAY && !nonTradingDates.has(isoDate)) {
      remaining -= 1;
    }
  }
  return new Date(currentMs).toISOString().slice(0, ISO_DATE_LENGTH);
}

export function dueSettlementLots(
  lots: readonly PendingLot[],
  tradingDate: string,
): readonly PendingLot[] {
  return lots
    .filter((lot) => lot.quantity > 0 && lot.availableOn <= tradingDate)
    .toSorted(
      (left, right) =>
        left.symbol.localeCompare(right.symbol) ||
        left.availableOn.localeCompare(right.availableOn),
    );
}

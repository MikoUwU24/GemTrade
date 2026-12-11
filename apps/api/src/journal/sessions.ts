const DAY_MS = 86_400_000;
const ISO_DATE_LENGTH = 10;
const SUNDAY = 0;
const SATURDAY = 6;

function nextDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + DAY_MS).toISOString().slice(0, ISO_DATE_LENGTH);
}

function isWeekend(date: string): boolean {
  const day = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return day === SUNDAY || day === SATURDAY;
}

/**
 * Counts trading sessions in `(from, to]`: weekdays that `trading_calendar` does not mark closed.
 * A trip opened and closed on the same date holds for 0 sessions.
 */
export function createSessionCounter(nonTradingDates: ReadonlySet<string>): (from: string, to: string) => number {
  return (from, to) => {
    let sessions = 0;
    for (let date = nextDate(from); date <= to; date = nextDate(date)) {
      if (!isWeekend(date) && !nonTradingDates.has(date)) sessions += 1;
    }
    return sessions;
  };
}

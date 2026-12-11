import { chartLayoutSchema, type ChartLayout } from "@gemtrade/contracts";

const keyFor = (symbol: string) => `gemtrade:chart-layout:${symbol}`;

export function readGuestLayout(symbol: string): ChartLayout | null {
  try {
    const raw = localStorage.getItem(keyFor(symbol));
    if (raw === null) return null;
    const validated = chartLayoutSchema.safeParse(JSON.parse(raw));
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

export function writeGuestLayout(symbol: string, layout: ChartLayout): void {
  try { localStorage.setItem(keyFor(symbol), JSON.stringify(layout)); } catch { /* Storage is optional. */ }
}

export function removeGuestLayout(symbol: string): void {
  try { localStorage.removeItem(keyFor(symbol)); } catch { /* Storage is optional. */ }
}

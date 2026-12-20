import {
  type Currency,
  CURRENCY_MINOR_DIGITS,
  isInternationalMarket,
  MARKET_TIME_ZONE,
  type Market,
  type SymbolOverviewResponse,
} from "@gemtrade/contracts";
import { createSymbolPriceFormatter } from "../../../international/market-display";
import { createScaledPriceFormatter } from "../../../lib/format-number";

export const MISSING = "—";
const LOCALE = "vi-VN";
const DECIMAL_BASE = 10;
/** Dividends such as 0.2625 USD need more digits than a price. */
const DIVIDEND_MAX_DIGITS = 4;

type PriceFormatter = (price: number | null) => string;
type CorporateAction = SymbolOverviewResponse["corporateActions"][number];
type SessionHours = NonNullable<SymbolOverviewResponse["sessionHours"]>;

/** Prices in the symbol's quote notation, "—" when the figure is missing. */
export function createOverviewPriceFormatter({ symbol, market, priceScale }: Pick<SymbolOverviewResponse, "symbol" | "market" | "priceScale">): PriceFormatter {
  const format = isInternationalMarket(market) ? createSymbolPriceFormatter(symbol) : createScaledPriceFormatter(priceScale);
  return (price) => (price === null ? MISSING : format(price));
}

function formatClock(isoTimestamp: string, market: Market): string {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone: MARKET_TIME_ZONE[market],
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(isoTimestamp));
}

/** Session in exchange time; TSE adds its lunch break. */
export function sessionHoursText(hours: SessionHours, market: Market): string {
  const session = `${formatClock(hours.opensAt, market)}–${formatClock(hours.closesAt, market)} (giờ sàn)`;
  if (hours.breakStartsAt === null || hours.breakEndsAt === null) return session;
  return `${session} · Nghỉ trưa ${formatClock(hours.breakStartsAt, market)}–${formatClock(hours.breakEndsAt, market)}`;
}

function cashText({ cashPerShare, cashPerShareScale }: CorporateAction, currency: Currency): string {
  if (cashPerShare === null) return "Cổ tức tiền mặt";
  const amount = cashPerShare / DECIMAL_BASE ** (cashPerShareScale + CURRENCY_MINOR_DIGITS[currency]);
  const format = new Intl.NumberFormat(LOCALE, { style: "currency", currency, maximumFractionDigits: DIVIDEND_MAX_DIGITS });
  return `Cổ tức ${format.format(amount)}/cp`;
}

/** `cash_per_share` is the wallet's minor unit × 10^scale, so a dividend of 1.92 pence reads £0.0192. */
export function corporateActionText(action: CorporateAction, currency: Currency): string {
  if (action.kind === "cash_dividend") return cashText(action, currency);
  const { ratioNumerator, ratioDenominator } = action;
  const label = action.kind === "split" ? "Chia tách" : "Cổ tức cổ phiếu";
  return ratioNumerator === null || ratioDenominator === null ? label : `${label} ${String(ratioNumerator)}:${String(ratioDenominator)}`;
}

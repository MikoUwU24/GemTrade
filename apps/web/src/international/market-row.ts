import { CURRENCY_MINOR_DIGITS, MARKET_CURRENCY, type InternationalMarket, type Market, type MarketPageRow } from "@gemtrade/contracts";
import { formatCompact, formatSignedPercent } from "../market/format-quote";
import { formatNumber } from "../lib/format-number";
import type { PriceColor } from "../pages/board/price-color";
import { createInternationalPriceFormatter } from "./market-display";

const MISSING = "—";
const DECIMAL_BASE = 10;

/** The tone of a basket row; only a market with price limits (TSE) has ceiling and floor rows. */
export function rowColor({ limit, changePct }: Pick<MarketPageRow, "limit" | "changePct">): PriceColor {
  if (limit !== null) return limit === "up" ? "ceil" : "floor";
  if (changePct === null || changePct === 0) return "ref";
  return changePct > 0 ? "up" : "down";
}

/** Wallet minor units as a compact amount with its currency code ("1,2 Tr GBP"). */
export function formatCompactMoney(amountMinor: number | null, market: Market): string {
  if (amountMinor === null) return MISSING;
  const currency = MARKET_CURRENCY[market];
  return `${formatCompact(amountMinor / DECIMAL_BASE ** CURRENCY_MINOR_DIGITS[currency])} ${currency}`;
}

export interface MarketRowTexts {
  readonly price: string;
  readonly change: string;
  readonly changePercent: string;
  readonly volume: string;
  readonly tradedValue: string;
}

/** BR-174: a symbol whose live price is lost shows no price; BR-206: neither does one never priced. */
export function marketRowTexts(row: MarketPageRow, market: InternationalMarket): MarketRowTexts {
  if (row.price === null || row.freshness === "lost") {
    return { price: MISSING, change: MISSING, changePercent: MISSING, volume: MISSING, tradedValue: MISSING };
  }
  const formatPrice = createInternationalPriceFormatter(market);
  return {
    price: formatPrice(row.price),
    change: row.change === null ? MISSING : `${row.change > 0 ? "+" : ""}${formatPrice(row.change)}`,
    changePercent: row.changePct === null ? MISSING : formatSignedPercent(row.changePct),
    volume: row.volume === null ? MISSING : formatNumber(row.volume),
    tradedValue: formatCompactMoney(row.tradedValueMinor, market),
  };
}

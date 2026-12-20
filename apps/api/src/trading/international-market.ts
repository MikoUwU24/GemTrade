import {
  INTERNATIONAL_MARKETS,
  type InternationalMarket,
  isInternationalMarket,
  MARKET_TIME_ZONE,
  type Market,
  splitMarketSymbol,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  internationalPolicyFor,
  type IntlMarketLimits,
  intlMarketPolicyFor,
  type IntlRuleMarket,
  type RuleSet,
} from "@gemtrade/trading-core";
import { type AnyInternationalPolicy, loadTsePriceBand } from "@gemtrade/trading-store";
import type { Kysely } from "kysely";

/** Market names in operator and user messages (`"XETRA market data feed is degraded; …"`). */
export const MARKET_LABEL: Readonly<Record<InternationalMarket, string>> = {
  us: "US",
  xetra: "XETRA",
  lse: "LSE",
  paris: "Euronext Paris",
  tse: "TSE",
};

/**
 * Time zone that decides an international order's trading date. The account is not tied to one market,
 * so the symbol's suffix picks it; a suffix-less symbol is rejected later and falls back to New York.
 */
export function internationalTimeZoneOf(symbol: string): string {
  const { market } = splitMarketSymbol(symbol);
  return isInternationalMarket(market) ? MARKET_TIME_ZONE[market] : MARKET_TIME_ZONE.us;
}

export function asIntlRuleMarket(market: Market): IntlRuleMarket | null {
  return market === "vn" || market === "us" ? null : market;
}

export function policyForInternationalInstrument(instrument: {
  readonly symbol: string;
  readonly market: InternationalMarket;
  readonly ftt: boolean;
}): AnyInternationalPolicy {
  const ruleMarket = asIntlRuleMarket(instrument.market);
  if (ruleMarket === null) return internationalPolicyFor(INTERNATIONAL_MARKETS.us.currency);
  return intlMarketPolicyFor({ market: ruleMarket, symbol: instrument.symbol, ftt: instrument.ftt });
}

/**
 * Limits an EU/JP order is checked against. EU markets only need a reference for MKT holds (latest
 * price); TSE adds the band and leaves `ceiling` / `floor` absent when no previous close exists.
 */
export async function loadIntlOrderLimits(
  db: Kysely<DB>,
  input: {
    readonly symbol: string;
    readonly market: IntlRuleMarket;
    readonly tradingDate: string;
    readonly rules: RuleSet;
    readonly latestClose: number | null;
  },
): Promise<IntlMarketLimits> {
  const marketRules = input.rules.intl[input.market].rules;
  const latestReference = input.latestClose ?? 0;
  if (marketRules.priceLimits === null) return { ref: latestReference };
  const band = await loadTsePriceBand(db, { symbol: input.symbol, tradingDate: input.tradingDate, rules: marketRules });
  if (band === null) return { ref: latestReference };
  return { ref: input.latestClose ?? band.ref, ceiling: band.ceiling, floor: band.floor };
}

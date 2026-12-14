import {
  type AccountKind,
  MARKET_TIME_ZONE,
  type MarketStatusValue,
  type OpenInternationalAccountResponse,
  type Position,
  type WalletBalance,
  type WalletCurrency,
  walletCurrencySchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  applyFx,
  assertSafeInt,
  basePolicy,
  derivativesPolicy,
  type DerivativesPolicy,
  fxQuote,
  type FxRates,
  internationalPolicy,
  type InternationalPolicy,
  internationalPolicyFor,
  tradingDateOf,
} from "@gemtrade/trading-core";
import {
  AccountInternationalExists,
  openInternationalAccount,
  readWallets,
} from "@gemtrade/trading-store";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import { type Kysely, sql } from "kysely";

import { readMarketStatus } from "../market/freshness.js";
import { ProblemError } from "../problem.js";
import { marketPhase } from "./market-phase.js";
import type { RulesCache } from "./rules-cache.js";

const HTTP_CONFLICT = 409;
const FX_SPREAD_NONE = 0;
const DUMMY_RATE = "1";

const PAIR_FOR_WALLET: Readonly<Record<Exclude<WalletCurrency, "USD">, keyof FxRates>> = {
  EUR: "EURUSD",
  GBP: "GBPUSD",
  JPY: "USDJPY",
};

export type DispatchedAccountPolicy = typeof basePolicy | DerivativesPolicy | InternationalPolicy;

/** Single policy dispatcher across base, derivatives, and international accounts. */
export function policyForAccount(
  kind: AccountKind,
  instrument?: { readonly currency?: string | null },
): DispatchedAccountPolicy {
  switch (kind) {
    case "base": {
      return basePolicy;
    }
    case "derivatives": {
      return derivativesPolicy;
    }
    case "international": {
      const parsed = walletCurrencySchema.safeParse(instrument?.currency);
      return parsed.success ? internationalPolicyFor(parsed.data) : internationalPolicy;
    }
  }
}

export async function loadLatestFxRateMap(db: Kysely<DB>): Promise<Map<keyof FxRates, string>> {
  const { rows } = await sql<{ pair: keyof FxRates; rate: string }>`
    SELECT DISTINCT ON (pair) pair, rate::text AS rate
    FROM fx_rates
    ORDER BY pair, ts DESC
  `.execute(db);
  return new Map(rows.map((row) => [row.pair, row.rate]));
}

export function walletValueUsdCents(
  wallet: WalletBalance,
  rates: ReadonlyMap<keyof FxRates, string>,
  context: { readonly accountId: string; readonly log: Pick<FastifyBaseLogger, "warn"> },
): number {
  const totalMinor = assertSafeInt(wallet.available + wallet.held, `walletTotal:${wallet.currency}`);
  if (totalMinor === 0) return 0;
  if (wallet.currency === "USD") return totalMinor;

  const pair = PAIR_FOR_WALLET[wallet.currency];
  if (!rates.has(pair)) {
    context.log.warn(
      { accountId: context.accountId, currency: wallet.currency, amountMinor: totalMinor, pair },
      "missing FX rate for non-zero wallet; excluding wallet from navUsdCents",
    );
    return 0;
  }
  const fxRates: FxRates = {
    EURUSD: rates.get("EURUSD") ?? DUMMY_RATE,
    GBPUSD: rates.get("GBPUSD") ?? DUMMY_RATE,
    USDJPY: rates.get("USDJPY") ?? DUMMY_RATE,
  };
  const rate = fxQuote(wallet.currency, "USD", fxRates);
  return applyFx({
    amountFromMinor: totalMinor,
    from: wallet.currency,
    to: "USD",
    rate,
    spreadBps: FX_SPREAD_NONE,
  });
}

function positionsValueUsdCents(positions: readonly Position[]): number {
  let total = 0;
  for (const position of positions) {
    const qty = assertSafeInt(position.available + position.held + position.pending, `posQty:${position.symbol}`);
    const price = position.lastClose ?? position.avgCost;
    total = assertSafeInt(total + assertSafeInt(qty * price, `posVal:${position.symbol}`), "navPositionsUsdCents");
  }
  return total;
}

/** Computes international account NAV in USD cents using exact integer FX math (no floats). */
export async function computeInternationalNavUsdCents(
  deps: { readonly db: Kysely<DB>; readonly log: Pick<FastifyBaseLogger, "warn"> },
  input: {
    readonly accountId: string;
    readonly wallets: readonly WalletBalance[];
    readonly positions: readonly Position[];
  },
): Promise<number> {
  const hasNonZeroForeign = input.wallets.some(
    (wallet) => wallet.currency !== "USD" && wallet.available + wallet.held > 0,
  );
  const rates = hasNonZeroForeign ? await loadLatestFxRateMap(deps.db) : new Map<keyof FxRates, string>();

  let nav = positionsValueUsdCents(input.positions);
  for (const wallet of input.wallets) {
    nav = assertSafeInt(
      nav + walletValueUsdCents(wallet, rates, { accountId: input.accountId, log: deps.log }),
      "navUsdCents",
    );
  }
  return nav;
}

/** Resolves US market status from Valkey `market:us:status`, falling back to US calendar phase. */
export async function loadInternationalMarketStatus(
  deps: { readonly db: Kysely<DB>; readonly redis: Redis; readonly log: Pick<FastifyBaseLogger, "warn"> },
  now: Date,
): Promise<MarketStatusValue> {
  const status = await readMarketStatus(deps.redis, "us", deps.log);
  if (status !== null) return status;
  const phase = await marketPhase(deps, { market: "us", exchange: "NASDAQ", now });
  return phase === "CONT" ? "open" : "closed";
}

export async function openPersonalInternationalAccount(
  deps: {
    readonly db: Kysely<DB>;
    readonly marketClock: () => Date;
    readonly rulesCache: RulesCache;
    readonly log: Pick<FastifyBaseLogger, "warn">;
  },
  userId: string,
): Promise<OpenInternationalAccountResponse> {
  const now = deps.marketClock();
  const tradingDate = tradingDateOf(now, MARKET_TIME_ZONE.us);
  const rules = await deps.rulesCache.forDate(tradingDate);
  try {
    const account = await openInternationalAccount(deps.db, {
      userId,
      initialCash: rules.us.initialCashUsdCents,
      now,
    });
    const wallets = await readWallets(deps.db, account.id);
    const navUsdCents = await computeInternationalNavUsdCents(
      { db: deps.db, log: deps.log },
      { accountId: account.id, wallets, positions: [] },
    );
    return {
      account: {
        id: account.id,
        kind: "international",
        wallets,
        navUsdCents,
      },
    };
  } catch (error) {
    if (error instanceof AccountInternationalExists) {
      throw new ProblemError(
        HTTP_CONFLICT,
        "ACCOUNT_INTERNATIONAL_EXISTS",
        "An active international account already exists for this user.",
      );
    }
    throw error;
  }
}

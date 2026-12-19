import {
  INTERNATIONAL_MARKETS,
  type InstrumentKind,
  type InstrumentStatus,
  MARKET_TIME_ZONE,
  type TradingInfo,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { instrumentRules, tradingDateOf } from "@gemtrade/trading-core";
import {
  loadFuturesContract,
  loadLastTradingDate,
  loadPriceLimits,
  loadTradableInstrument,
  type LoadedInstrument,
  loadTsePriceBand,
  resolveFuturesAlias,
} from "@gemtrade/trading-store";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import { assertVnInstrument } from "../market/guards.js";
import { asIntlRuleMarket } from "./international-market.js";
import { ProblemError } from "../problem.js";
import { marketPhase, readMarketPhase } from "./market-phase.js";
import type { RulesCache } from "./rules-cache.js";

const HTTP_NOT_FOUND = 404;

interface TradingInfoContext {
  readonly symbol: string;
  readonly contractSymbol: string;
  readonly instrument: NonNullable<Awaited<ReturnType<typeof loadTradableInstrument>>>;
  readonly priceScale: number;
  readonly tradingDate: string;
  readonly phase: Awaited<ReturnType<typeof readMarketPhase>>;
  readonly limits: Awaited<ReturnType<typeof loadPriceLimits>>;
  readonly tradable: boolean;
  readonly lastTradingDate: string | null;
  readonly ruleSet: Awaited<ReturnType<RulesCache["forDate"]>>;
}

async function buildFuturesTradingInfo(db: Kysely<DB>, context: TradingInfoContext): Promise<TradingInfo> {
  const contract = await loadFuturesContract(db, context.contractSymbol);
  if (contract === undefined) {
    throw new ProblemError(HTTP_NOT_FOUND, "INSTRUMENT_NOT_FOUND", `Contract ${context.contractSymbol} missing.`);
  }
  const { futures } = context.ruleSet;
  return {
    symbol: context.symbol,
    contractSymbol: context.contractSymbol,
    kind: context.instrument.kind as InstrumentKind,
    exchange: context.instrument.exchange,
    status: context.instrument.status as InstrumentStatus,
    priceScale: context.priceScale,
    tradingDate: context.tradingDate,
    phase: context.phase,
    tradable: context.tradable,
    lastTradingDate: context.lastTradingDate,
    lotSize: futures.lotSize,
    tickSizes: futures.tickSizes,
    limits: context.limits,
    fees: null,
    futures: {
      vndPerPriceUnit: contract.vndPerPriceUnit,
      initialMarginBps: futures.initialMarginBps,
      feePerContract: futures.feePerContract,
      taxBps: futures.taxBps,
    },
  };
}

function buildBaseTradingInfo(context: TradingInfoContext): TradingInfo {
  const rulesForInstrument =
    context.instrument.kind === "index"
      ? { lotSize: 1, tickTable: [{ minPrice: 0, tick: 1 }] }
      : instrumentRules(context.instrument, context.ruleSet);

  return {
    symbol: context.symbol,
    contractSymbol: context.contractSymbol,
    kind: context.instrument.kind as InstrumentKind,
    exchange: context.instrument.exchange,
    status: context.instrument.status as InstrumentStatus,
    priceScale: context.priceScale,
    tradingDate: context.tradingDate,
    phase: context.phase,
    tradable: context.tradable,
    lastTradingDate: context.lastTradingDate,
    lotSize: rulesForInstrument.lotSize,
    tickSizes: rulesForInstrument.tickTable,
    limits: context.limits,
    fees: context.instrument.kind === "index" ? null : context.ruleSet.fees,
    futures: null,
  };
}

function isInstrumentTradable(
  instrument: LoadedInstrument,
  tradingDate: string,
  lastTradingDate: string | null,
): boolean {
  return (
    instrument.status === "listed" &&
    instrument.kind !== "index" &&
    (lastTradingDate === null || tradingDate <= lastTradingDate)
  );
}

async function buildUsTradingInfo(
  deps: { readonly db: Kysely<DB>; readonly redis: Redis; readonly rules: RulesCache; readonly log: FastifyBaseLogger },
  input: {
    readonly symbol: string;
    readonly contractSymbol: string;
    readonly instrument: LoadedInstrument;
    readonly priceScale: number;
    readonly lastTradingDate: string | null;
    readonly now: Date;
  },
): Promise<TradingInfo> {
  const { symbol, contractSymbol, instrument, priceScale, lastTradingDate, now } = input;
  const tradingDate = tradingDateOf(now, MARKET_TIME_ZONE.us);
  const [ruleSet, phase, latestPrice] = await Promise.all([
    deps.rules.forDate(tradingDate),
    marketPhase({ db: deps.db, redis: deps.redis, log: deps.log }, { market: "us", exchange: instrument.exchange, now }),
    deps.db.selectFrom("latest_prices").select("close").where("symbol", "=", contractSymbol).executeTakeFirst(),
  ]);
  const refPrice = latestPrice !== undefined && latestPrice.close > 0 ? latestPrice.close : null;

  return {
    symbol,
    contractSymbol,
    kind: instrument.kind as InstrumentKind,
    exchange: instrument.exchange,
    status: instrument.status as InstrumentStatus,
    priceScale,
    tradingDate,
    phase,
    tradable: isInstrumentTradable(instrument, tradingDate, lastTradingDate),
    lastTradingDate,
    lotSize: ruleSet.us.lotSize,
    tickSizes: ruleSet.us.tickSizes,
    limits: null,
    fees: { tradeFeeBps: ruleSet.usFees.buyFeeBps, sellTaxBps: ruleSet.usFees.sellFeeBps },
    futures: null,
    us: {
      minTradablePrice: ruleSet.us.minTradablePrice,
      mktHoldBps: ruleSet.us.mktHoldBps,
      secFeeSellPerMillion: ruleSet.usFees.secFeeSellPerMillion,
      refPrice,
    },
  };
}

type TradingInfoDeps = { readonly db: Kysely<DB>; readonly redis: Redis; readonly rules: RulesCache; readonly log: FastifyBaseLogger };

interface IntlTradingInfoInput {
  readonly symbol: string;
  readonly contractSymbol: string;
  readonly instrument: LoadedInstrument;
  readonly market: NonNullable<ReturnType<typeof asIntlRuleMarket>>;
  readonly priceScale: number;
  readonly lastTradingDate: string | null;
  readonly now: Date;
}

/** XETRA, LSE, Euronext Paris and TSE: lot, tick table, fees, buy tax and, on TSE, today's band (D9). */
async function buildIntlTradingInfo(deps: TradingInfoDeps, input: IntlTradingInfoInput): Promise<TradingInfo> {
  const { symbol, contractSymbol, instrument, market, priceScale, lastTradingDate, now } = input;
  const info = INTERNATIONAL_MARKETS[market];
  const tradingDate = tradingDateOf(now, info.timeZone);
  const ruleSet = await deps.rules.forDate(tradingDate);
  const { rules, fees } = ruleSet.intl[market];
  const [phase, latestPrice, band] = await Promise.all([
    marketPhase({ db: deps.db, redis: deps.redis, log: deps.log }, { market, exchange: instrument.exchange, now }),
    deps.db.selectFrom("latest_prices").select("close").where("symbol", "=", contractSymbol).executeTakeFirst(),
    rules.priceLimits === null ? Promise.resolve(null) : loadTsePriceBand(deps.db, { symbol: contractSymbol, tradingDate, rules }),
  ]);
  const buyTaxBps = fees.buyTaxScope === "all" || (fees.buyTaxScope === "ftt_flagged" && instrument.ftt) ? fees.buyTaxBps : 0;
  return {
    symbol,
    contractSymbol,
    kind: instrument.kind as InstrumentKind,
    exchange: instrument.exchange,
    status: instrument.status as InstrumentStatus,
    priceScale,
    tradingDate,
    phase,
    tradable: isInstrumentTradable(instrument, tradingDate, lastTradingDate),
    lastTradingDate,
    lotSize: rules.lotSize,
    tickSizes: rules.tickSizes,
    limits: band === null ? null : { ref: band.ref, ceil: band.ceiling, floor: band.floor },
    fees: { tradeFeeBps: fees.buyFeeBps, sellTaxBps: 0 },
    futures: null,
    international: {
      market,
      currency: info.currency,
      priceDivisor: info.priceDivisor,
      buyFeeBps: fees.buyFeeBps,
      sellFeeBps: fees.sellFeeBps,
      buyTaxBps,
      mktHoldBps: rules.mktHoldBps,
      refPrice: latestPrice !== undefined && latestPrice.close > 0 ? latestPrice.close : null,
      band: band === null ? null : { ceiling: band.ceiling, floor: band.floor },
    },
  };
}

async function buildVnTradingInfo(
  deps: { readonly db: Kysely<DB>; readonly redis: Redis; readonly rules: RulesCache; readonly log: FastifyBaseLogger },
  input: {
    readonly symbol: string;
    readonly contractSymbol: string;
    readonly instrument: LoadedInstrument;
    readonly priceScale: number;
    readonly tradingDate: string;
    readonly lastTradingDate: string | null;
  },
): Promise<TradingInfo> {
  const { symbol, contractSymbol, instrument, priceScale, tradingDate, lastTradingDate } = input;
  const phaseMarket = instrument.kind === "future" ? "DERIVATIVES" : instrument.exchange;
  const ruleSet = await deps.rules.forDate(tradingDate);
  const [phase, limits] = await Promise.all([
    readMarketPhase(deps.redis, phaseMarket, deps.log),
    loadPriceLimits(deps.db, { instrument, tradingDate, rules: ruleSet }),
  ]);
  const context: TradingInfoContext = {
    symbol,
    contractSymbol,
    instrument,
    priceScale,
    tradingDate,
    phase,
    limits,
    tradable: isInstrumentTradable(instrument, tradingDate, lastTradingDate),
    lastTradingDate,
    ruleSet,
  };
  return instrument.kind === "future" ? buildFuturesTradingInfo(deps.db, context) : buildBaseTradingInfo(context);
}

export async function loadTradingInfo(
  deps: {
    readonly db: Kysely<DB>;
    readonly redis: Redis;
    readonly rules: RulesCache;
    readonly marketClock: () => Date;
    readonly log: FastifyBaseLogger;
  },
  rawSymbol: string,
): Promise<TradingInfo> {
  const symbol = rawSymbol.trim().toUpperCase();
  const now = deps.marketClock();
  const tradingDate = tradingDateOf(now);
  const resolved = await resolveFuturesAlias(deps.db, { symbol, tradingDate });
  if (resolved === null) {
    throw new ProblemError(HTTP_NOT_FOUND, "INSTRUMENT_NOT_FOUND", `No live contract for ${symbol}.`);
  }
  const contractSymbol = resolved.contract;
  const [instrument, rawRow, lastTradingDate] = await Promise.all([
    loadTradableInstrument(deps.db, contractSymbol),
    deps.db.selectFrom("instruments").select(["price_scale"]).where("symbol", "=", contractSymbol).executeTakeFirst(),
    loadLastTradingDate(deps.db, contractSymbol),
  ]);
  if (instrument === undefined || rawRow === undefined) {
    throw new ProblemError(HTTP_NOT_FOUND, "INSTRUMENT_NOT_FOUND", `Instrument ${symbol} not found.`);
  }
  if (instrument.market === "us") {
    return buildUsTradingInfo(deps, {
      symbol, contractSymbol, instrument, priceScale: rawRow.price_scale, lastTradingDate, now,
    });
  }
  const intlMarket = asIntlRuleMarket(instrument.market);
  if (intlMarket !== null) {
    return buildIntlTradingInfo(deps, {
      symbol, contractSymbol, instrument, market: intlMarket, priceScale: rawRow.price_scale, lastTradingDate, now,
    });
  }
  assertVnInstrument(instrument);
  return buildVnTradingInfo(deps, {
    symbol, contractSymbol, instrument, priceScale: rawRow.price_scale, tradingDate, lastTradingDate,
  });
}

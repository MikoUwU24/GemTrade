import type { DerivativesAccountDetail, FuturesRuleParams } from "@gemtrade/contracts";
import {
  assessMarginRisk,
  marginSnapshot,
  marginUtilizationBps,
  type FuturesExposure,
  type MarginRiskLevel,
} from "@gemtrade/trading-core";
import { futuresBasis } from "../lib/futures-basis";

const VN30_INDEX_SCALE = 2;

export interface ContractSpec {
  readonly vndPerPriceUnit: number;
  readonly priceScale: number;
}

export const DEFAULT_VN30F_CONTRACT: ContractSpec = {
  vndPerPriceUnit: 10_000,
  priceScale: 1,
};

export const DEFAULT_VN30F_RULES: FuturesRuleParams = {
  lotSize: 1,
  tickSizes: [{ minPrice: 0, tick: 1 }],
  bandBps: 700,
  initialMarginBps: 1_700,
  feePerContract: 20_000,
  taxBps: 5,
  marginWarnBps: 8_000,
  marginLiquidateBps: 9_000,
};

export interface DerivativesViewInput {
  readonly detail: DerivativesAccountDetail;
  readonly liveMarks: ReadonlyMap<string, number>;
  readonly vn30: number | null;
  readonly rules: FuturesRuleParams;
  readonly contracts: ReadonlyMap<string, ContractSpec>;
}

export interface DerivativesRow {
  readonly symbol: string;
  readonly netQuantity: number;
  readonly avgPrice: number;
  readonly lastSettlePrice: number | null;
  readonly markPrice: number | null;
  readonly unrealizedPnl: number;
  readonly basis: number | null;
  readonly priceScale: number;
}

export interface DerivativesSummary {
  readonly netAsset: number;
  readonly marginInUse: number;
  readonly marginAvailable: number;
  readonly utilizationBps: number | null;
  readonly level: MarginRiskLevel;
}

export interface DerivativesView {
  readonly rows: readonly DerivativesRow[];
  readonly summary: DerivativesSummary;
}

function requireContractSpec(
  contracts: ReadonlyMap<string, ContractSpec>,
  symbol: string,
): ContractSpec {
  const spec = contracts.get(symbol);
  if (!spec) {
    throw new RangeError(`Missing contract spec for ${symbol}`);
  }
  return spec;
}

function computeBasis(input: {
  readonly markPrice: number | null;
  readonly vn30: number | null;
  readonly priceScale: number;
}): number | null {
  if (input.markPrice === null || input.markPrice <= 0) return null;
  if (input.vn30 === null || input.vn30 <= 0) return null;
  return futuresBasis(input.markPrice, input.vn30, {
    future: input.priceScale,
    index: VN30_INDEX_SCALE,
  });
}

function buildPositionEntry(input: {
  readonly position: DerivativesAccountDetail["positions"][number];
  readonly spec: ContractSpec;
  readonly liveMark: number | undefined;
  readonly vn30: number | null;
}): { readonly exposure: FuturesExposure; readonly row: DerivativesRow } {
  const { position, spec, liveMark, vn30 } = input;
  const markPrice = liveMark !== undefined && liveMark > 0 ? liveMark : position.markPrice;
  const refPrice = position.lastSettlePrice ?? position.avgPrice;
  const effectiveMark = markPrice ?? refPrice;
  const unrealizedPnl = (effectiveMark - refPrice) * position.netQuantity * spec.vndPerPriceUnit;

  return {
    exposure: {
      symbol: position.symbol,
      netQuantity: position.netQuantity,
      avgPrice: position.avgPrice,
      lastSettlePrice: position.lastSettlePrice,
      markPrice,
      vndPerPriceUnit: spec.vndPerPriceUnit,
    },
    row: {
      symbol: position.symbol,
      netQuantity: position.netQuantity,
      avgPrice: position.avgPrice,
      lastSettlePrice: position.lastSettlePrice,
      markPrice,
      unrealizedPnl,
      basis: computeBasis({ markPrice, vn30, priceScale: spec.priceScale }),
      priceScale: spec.priceScale,
    },
  };
}

function computeServerPositionMargin(input: {
  readonly detail: DerivativesAccountDetail;
  readonly contracts: ReadonlyMap<string, ContractSpec>;
  readonly rules: FuturesRuleParams;
}): number {
  const exposures: FuturesExposure[] = input.detail.positions.map((position) => ({
    symbol: position.symbol,
    netQuantity: position.netQuantity,
    avgPrice: position.avgPrice,
    lastSettlePrice: position.lastSettlePrice,
    markPrice: position.markPrice,
    vndPerPriceUnit: requireContractSpec(input.contracts, position.symbol).vndPerPriceUnit,
  }));
  return marginSnapshot({
    account: {
      cash: input.detail.cash.balance,
      positions: exposures,
      openOrders: [],
    },
    rules: input.rules,
  }).marginInUse;
}

export function buildDerivativesView(input: DerivativesViewInput): DerivativesView {
  const { detail, liveMarks, vn30, rules, contracts } = input;
  const entries = detail.positions.map((position) =>
    buildPositionEntry({
      position,
      spec: requireContractSpec(contracts, position.symbol),
      liveMark: liveMarks.get(position.symbol),
      vn30,
    }),
  );

  const serverPositionMargin = computeServerPositionMargin({ detail, contracts, rules });
  const openOrderMargin = Math.max(0, detail.margin.marginInUse - serverPositionMargin);

  const liveSnapshot = marginSnapshot({
    account: {
      cash: detail.cash.balance,
      positions: entries.map((entry) => entry.exposure),
      openOrders: [],
    },
    rules,
  });

  const marginInUse = liveSnapshot.marginInUse + openOrderMargin;
  const marginAvailable = liveSnapshot.netAsset - marginInUse;
  const totalSnapshot = { netAsset: liveSnapshot.netAsset, marginInUse };

  return {
    rows: entries.map((entry) => entry.row),
    summary: {
      netAsset: liveSnapshot.netAsset,
      marginInUse,
      marginAvailable,
      utilizationBps: marginUtilizationBps(totalSnapshot),
      level: assessMarginRisk({ snapshot: totalSnapshot, rules }),
    },
  };
}

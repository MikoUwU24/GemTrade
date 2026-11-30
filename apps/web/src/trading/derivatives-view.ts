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

  const snapshot = marginSnapshot({
    account: {
      cash: detail.cash.balance,
      positions: entries.map((entry) => entry.exposure),
      openOrders: [],
    },
    rules,
  });

  return {
    rows: entries.map((entry) => entry.row),
    summary: {
      netAsset: snapshot.netAsset,
      marginInUse: snapshot.marginInUse,
      marginAvailable: snapshot.marginAvailable,
      utilizationBps: marginUtilizationBps(snapshot),
      level: assessMarginRisk({ snapshot, rules }),
    },
  };
}

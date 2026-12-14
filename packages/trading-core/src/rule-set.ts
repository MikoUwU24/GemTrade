import type {
  CorporateRuleParams,
  CorporateUsRuleParams,
  CwRuleParams,
  ExchangeRuleParams,
  FeeRuleParams,
  FuturesRuleParams,
  MatchingRuleParams,
  RuleScope,
  RuleSetRecord,
  TickTable,
  UsFeeRuleParams,
  UsRuleParams,
} from "@gemtrade/contracts";

export type Exchange = "HOSE" | "HNX" | "UPCOM";
export type UsRules = UsRuleParams;

export interface RuleSet {
  readonly exchanges: Readonly<Record<Exchange, ExchangeRuleParams>>;
  readonly cw: CwRuleParams;
  readonly futures: FuturesRuleParams;
  readonly fees: FeeRuleParams;
  readonly matching: MatchingRuleParams;
  readonly corporate: CorporateRuleParams;
  readonly corporateUs: CorporateUsRuleParams;
  readonly us: UsRuleParams;
  readonly usFees: UsFeeRuleParams;
}

export interface TradableInstrument {
  readonly symbol: string;
  readonly kind: "stock" | "etf" | "cw" | "future" | "index";
  readonly exchange: "HOSE" | "HNX" | "UPCOM" | "INDEX" | "NYSE" | "NASDAQ";
  readonly status: "listed" | "suspended" | "delisted" | "expired";
}

export interface InstrumentRules {
  readonly lotSize: number;
  readonly settlementDays: number;
  readonly tickTable: TickTable;
  readonly bandBps: number | null;
}

export class RuleSetIncompleteError extends Error {
  constructor(scope: RuleScope, tradingDate: string) {
    super(`Missing rule set for scope ${scope} on or before ${tradingDate}`);
    this.name = "RuleSetIncompleteError";
  }
}

function latestRecord<S extends RuleSetRecord["scope"]>(
  records: readonly RuleSetRecord[],
  scope: S,
  tradingDate: string,
): Extract<RuleSetRecord, { scope: S }> {
  let best: Extract<RuleSetRecord, { scope: S }> | undefined;
  for (const record of records) {
    if (record.scope !== scope || record.effectiveFrom > tradingDate) continue;
    if (best === undefined || record.effectiveFrom > best.effectiveFrom) {
      best = record as Extract<RuleSetRecord, { scope: S }>;
    }
  }
  if (best === undefined) {
    throw new RuleSetIncompleteError(scope, tradingDate);
  }
  return best;
}

export function buildRuleSet(records: readonly RuleSetRecord[], tradingDate: string): RuleSet {
  return {
    exchanges: {
      HOSE: latestRecord(records, "HOSE", tradingDate).params,
      HNX: latestRecord(records, "HNX", tradingDate).params,
      UPCOM: latestRecord(records, "UPCOM", tradingDate).params,
    },
    cw: latestRecord(records, "CW", tradingDate).params,
    futures: latestRecord(records, "VN30F", tradingDate).params,
    fees: latestRecord(records, "FEES", tradingDate).params,
    matching: latestRecord(records, "MATCHING", tradingDate).params,
    corporate: latestRecord(records, "CORPORATE", tradingDate).params,
    corporateUs: latestRecord(records, "CORPORATE_US", tradingDate).params,
    us: latestRecord(records, "US", tradingDate).params,
    usFees: latestRecord(records, "US_FEES", tradingDate).params,
  };
}

export function instrumentRules(instrument: TradableInstrument, rules: RuleSet): InstrumentRules {
  if (
    instrument.kind === "future" ||
    instrument.kind === "index" ||
    instrument.exchange === "INDEX" ||
    instrument.exchange === "NYSE" ||
    instrument.exchange === "NASDAQ"
  ) {
    throw new Error(`Instrument ${instrument.symbol} (${instrument.kind}) is not tradable on a base account`);
  }
  if (instrument.kind === "cw") {
    return {
      lotSize: rules.cw.lotSize,
      settlementDays: rules.cw.settlementDays,
      tickTable: rules.cw.tickSizes,
      bandBps: null,
    };
  }
  const exchange = rules.exchanges[instrument.exchange];
  return {
    lotSize: exchange.lotSize,
    settlementDays: exchange.settlementDays,
    tickTable: instrument.kind === "etf" ? exchange.tickSizes.etf : exchange.tickSizes.stock,
    bandBps: exchange.bandBps,
  };
}

import seed from "@gemtrade/contracts/market-rules/seed.json";
import { marketRulesSeedSchema } from "@gemtrade/contracts";

const BPS_PER_PERCENT = 100;
const RULES = marketRulesSeedSchema.parse(seed);

type RuleRecord = (typeof RULES)[number];

function isScope<Scope extends RuleRecord["scope"]>(scope: Scope) {
  return (record: RuleRecord): record is Extract<RuleRecord, { scope: Scope }> => record.scope === scope;
}

function newest<Rule extends RuleRecord>(records: readonly Rule[]): Rule["params"] {
  const latest = records.toSorted((first, second) => second.effectiveFrom.localeCompare(first.effectiveFrom))[0];
  if (latest === undefined) throw new Error("Market rules seed lacks a scope /learn needs; check packages/contracts/market-rules/seed.json");
  return latest.params;
}

/** The seeded market rules the simulator enforces (packages/contracts/market-rules/seed.json), never retyped. */
export const LEARN_RULES = {
  hose: newest(RULES.filter(isScope("HOSE"))),
  hnx: newest(RULES.filter(isScope("HNX"))),
  upcom: newest(RULES.filter(isScope("UPCOM"))),
  futures: newest(RULES.filter(isScope("VN30F"))),
} as const;

export function bpsToPercent(bps: number): number {
  return bps / BPS_PER_PERCENT;
}

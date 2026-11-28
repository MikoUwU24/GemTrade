import { type RuleSetRecord, ruleSetRecordSchema } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { buildRuleSet, type RuleSet } from "@gemtrade/trading-core";
import type { Kysely } from "kysely";

export async function loadRuleSet(db: Kysely<DB>, tradingDate: string): Promise<RuleSet> {
  const rows = await db
    .selectFrom("market_rule_sets")
    .select(["scope", "effective_from", "params"])
    .where("scope", "<>", "VN30F")
    .execute();

  const records: RuleSetRecord[] = rows.map((row) =>
    ruleSetRecordSchema.parse({
      scope: row.scope,
      effectiveFrom: row.effective_from,
      params: row.params,
    }),
  );
  return buildRuleSet(records, tradingDate);
}

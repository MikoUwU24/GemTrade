import {
  type CompiledQuery,
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { describe, expect, it } from "vitest";
import { compileConditions } from "./compile.js";
import { historySnapshotSource } from "./history-source.js";

function createTestDatabase(): Kysely<Record<string, Record<string, unknown>>> {
  return new Kysely({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}

function compileHistorySelect(asOf: string): CompiledQuery {
  return createTestDatabase()
    .selectFrom(historySnapshotSource(asOf).as("live"))
    .selectAll()
    .compile();
}

describe("historySnapshotSource", () => {
  it("reads from gold.screener_snapshot_history with eod price_source and binds asOf", () => {
    const asOf = "2030-04-01";
    const compiled = compileHistorySelect(asOf);

    expect(compiled.sql).toContain("gold.screener_snapshot_history");
    expect(compiled.sql).not.toContain("latest_prices");
    expect(compiled.sql).not.toContain(asOf);
    expect(compiled.sql).toMatch(/s\.price\s+AS\s+price_used/i);
    expect(compiled.sql).toMatch(/'eod'(?:::text)?\s+AS\s+price_source/i);
    expect(compiled.sql).toContain("s.kind IN ('stock', 'etf')");
    expect(compiled.parameters).toEqual([asOf]);
  });

  it("never interpolates untrusted asOf input into SQL", () => {
    const injection = "2030-04-01'; DROP TABLE gold.screener_snapshot_history; --";
    const compiled = compileHistorySelect(injection);

    expect(compiled.sql).not.toContain("DROP TABLE");
    expect(compiled.parameters).toEqual([injection]);
  });

  it("composes with compileConditions when aliased as live", () => {
    const asOf = "2030-04-02";
    const peLimit = 12;
    const compiled = createTestDatabase()
      .selectFrom(historySnapshotSource(asOf).as("live"))
      .select("live.symbol")
      .where(compileConditions([{ field: "pe", op: "lt", value: peLimit }]))
      .compile();

    expect(compiled.sql).toContain("gold.screener_snapshot_history");
    expect(compiled.sql).toContain('"live"."price_used"');
    expect(compiled.parameters).toEqual([asOf, peLimit]);
  });
});

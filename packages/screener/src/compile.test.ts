import { type ScreenCondition, screenQuerySchema } from "@gemtrade/contracts";
import {
  type CompiledQuery,
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { describe, expect, it } from "vitest";
import { compileConditions, compileOrderBy, selectedFields } from "./compile.js";
import { liveSnapshotSource } from "./live-source.js";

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

function compileWhere(conditions: readonly ScreenCondition[]): CompiledQuery {
  return createTestDatabase()
    .selectFrom(liveSnapshotSource().as("live"))
    .selectAll()
    .where(compileConditions(conditions))
    .compile();
}

describe("compileConditions", () => {
  it("values are bound, never inlined", () => {
    const injection = "'; DROP TABLE users; --";
    const compiled = compileWhere([{ field: "industry", op: "in", values: [injection] }]);

    expect(compiled.sql).not.toContain("DROP");
    expect(compiled.parameters).toContainEqual([injection]);
  });

  it("between binds two parameters", () => {
    const minValue = 50;
    const maxValue = 70;
    const compiled = compileWhere([
      { field: "rsi14", op: "between", min: minValue, max: maxValue },
    ]);

    expect(compiled.sql).toContain("BETWEEN");
    expect(compiled.parameters).toContain(minValue);
    expect(compiled.parameters).toContain(maxValue);
  });

  it("compiles numeric comparisons and boolean is conditions", () => {
    const peLimit = 12;
    const compiled = compileWhere([
      { field: "pe", op: "lt", value: peLimit },
      { field: "golden_cross_5d", op: "is", value: true },
      { field: "macd_cross_up", op: "is", value: false },
    ]);

    expect(compiled.sql).toContain("IS TRUE");
    expect(compiled.sql).toContain("IS FALSE");
    expect(compiled.sql).toContain("AND");
    expect(compiled.parameters).toContain(peLimit);
  });

  it("empty conditions compile to true", () => {
    const compiled = compileWhere([]);

    expect(compiled.sql).toMatch(/where\s+true\b/i);
    expect(compiled.parameters).toEqual([]);
  });
});

describe("compileOrderBy and selectedFields", () => {
  it("order by uses NULLS LAST and symbol tiebreak", () => {
    const db = createTestDatabase();
    const ascCompiled = db
      .selectFrom(liveSnapshotSource().as("live"))
      .selectAll()
      .orderBy(compileOrderBy({ field: "pe", direction: "asc" }))
      .compile();

    expect(ascCompiled.sql).toMatch(/ASC NULLS LAST,\s*"live"\."symbol" ASC/);

    const descCompiled = db
      .selectFrom(liveSnapshotSource().as("live"))
      .selectAll()
      .orderBy(compileOrderBy({ field: "market_cap", direction: "desc" }))
      .compile();

    expect(descCompiled.sql).toMatch(/DESC NULLS LAST,\s*"live"\."symbol" ASC/);
  });

  it("selectedFields dedupes and keeps order", () => {
    const roeThreshold = 0.15;
    const query = screenQuerySchema.parse({
      columns: ["pe", "roe"],
      conditions: [{ field: "roe", op: "gt", value: roeThreshold }],
      sort: { field: "market_cap", direction: "desc" },
    });

    expect(selectedFields(query)).toEqual(["pe", "roe", "market_cap"]);
  });

  it("selectedFields omits symbol sort field", () => {
    const query = screenQuerySchema.parse({
      columns: ["pe"],
      conditions: [],
      sort: { field: "symbol", direction: "asc" },
    });

    expect(selectedFields(query)).toEqual(["pe"]);
  });
});

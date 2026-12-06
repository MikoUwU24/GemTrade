import { SCREENER_FIELD_IDS, screenerFieldIdSchema } from "@gemtrade/contracts";
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { describe, expect, it } from "vitest";
import { applicableExpression, listFieldInfo, SCREENER_FIELDS } from "./fields.js";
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

describe("screener field catalog", () => {
  it("catalog covers every contract field exactly once", () => {
    const catalogKeys = Object.keys(SCREENER_FIELDS).sort();
    const contractKeys = [...screenerFieldIdSchema.options].sort();
    expect(catalogKeys).toEqual(contractKeys);
    expect(catalogKeys).toHaveLength(SCREENER_FIELD_IDS.length);

    for (const id of SCREENER_FIELD_IDS) {
      expect(SCREENER_FIELDS[id].info.id).toBe(id);
    }
  });

  it("listFieldInfo preserves contract field order", () => {
    const listed = listFieldInfo().map((entry) => entry.id);
    expect(listed).toEqual([...SCREENER_FIELD_IDS]);
  });

  it("gross_margin applies to normal only", () => {
    const db = createTestDatabase();
    const compiled = db
      .selectFrom(liveSnapshotSource().as("live"))
      .select(applicableExpression("gross_margin").as("gross_margin"))
      .compile();

    expect(compiled.sql).toContain("company_type");
    expect(compiled.parameters).toContainEqual(["normal"]);
    expect(SCREENER_FIELDS.gross_margin.info.appliesTo).toEqual(["normal"]);
  });

  it("price-dependent fields compute from live.price_used", () => {
    const db = createTestDatabase();
    const priceDependentFields = listFieldInfo().filter((entry) => entry.priceDependent);
    expect(priceDependentFields.length).toBeGreaterThan(0);

    for (const entry of priceDependentFields) {
      const compiled = db
        .selectFrom(liveSnapshotSource().as("live"))
        .select(applicableExpression(entry.id).as("value"))
        .compile();

      expect(compiled.sql).toContain('"live"."price_used"');
    }
  });

  it("liveSnapshotSource joins instruments and latest_prices and filters stocks/etfs", () => {
    const db = createTestDatabase();
    const compiled = db.selectFrom(liveSnapshotSource().as("live")).selectAll().compile();

    expect(compiled.sql).toContain("gold.screener_snapshot");
    expect(compiled.sql).toContain("public.instruments");
    expect(compiled.sql).toContain("public.latest_prices");
    expect(compiled.sql).toContain("Asia/Ho_Chi_Minh");
    expect(compiled.sql).toContain("price_used");
    expect(compiled.sql).toContain("price_source");
    expect(compiled.sql).toContain("('stock', 'etf')");
  });
});

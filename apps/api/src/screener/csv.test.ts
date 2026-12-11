import type { ScreenerFieldId, ScreenRow } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { screenRowsToCsv } from "./csv.js";

const SAMPLE_PE = 11.5;

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  for (const item of items) {
    yield item;
  }
}

async function collectCsv(
  rows: readonly ScreenRow[],
  fields: readonly ScreenerFieldId[],
): Promise<string> {
  const chunks: string[] = [];
  for await (const chunk of screenRowsToCsv(fromArray(rows), fields)) {
    chunks.push(chunk);
  }
  return chunks.join("");
}

describe("screenRowsToCsv", () => {
  it("header starts with BOM and lists fields in order", async () => {
    const rows: readonly ScreenRow[] = [
      {
        symbol: "VCB",
        exchange: "HOSE",
        kind: "stock",
        companyType: "bank",
        industry: 'Ngân hàng, "lớn"',
        priceSource: "live",
        values: { pe: SAMPLE_PE, roe: null },
      },
    ];

    const csv = await collectCsv(rows, ["pe", "roe"]);

    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toBe(
      "\uFEFF" +
        "symbol,exchange,kind,company_type,industry,price_source,pe,roe\r\n" +
        'VCB,HOSE,stock,bank,"Ngân hàng, ""lớn""",live,11.5,\r\n',
    );
  });
});

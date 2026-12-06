import type { ScreenerFieldId, ScreenRow } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { escapeCsvCell, screenRowsToCsv } from "./csv.js";

const SAMPLE_RATIO = 12.5;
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

describe("escapeCsvCell", () => {
  it("escapes comma, quote, newline", () => {
    expect(escapeCsvCell('Ngân hàng, "lớn"\n')).toBe('"Ngân hàng, ""lớn""\n"');
    expect(escapeCsvCell("line1\r\nline2")).toBe('"line1\r\nline2"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell("plain")).toBe("plain");
    expect(escapeCsvCell(SAMPLE_RATIO)).toBe("12.5");
    expect(escapeCsvCell(true)).toBe("true");
  });

  it("null is empty cell", () => {
    expect(escapeCsvCell(null)).toBe("");
  });
});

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

import type { Quote } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { GROUP_HEADER_PX, industryTreemap, OTHER_INDUSTRY, type SymbolMeta } from "./industry-treemap";

const SIZE = { width: 400, height: 200 };
const PRICE = 10_000;
const BIG_SHARES = 3_000_000;
const SMALL_SHARES = 1_000_000;
const BANK_TO_TECH = (BIG_SHARES + SMALL_SHARES) / SMALL_SHARES;
const BANK1_TO_BANK2 = BIG_SHARES / SMALL_SHARES;

function quoteOf(sym: string, vol = 1): Quote {
  return { v: 1, sym, ts: 0, px: PRICE, ref: PRICE, ceil: PRICE, floor: PRICE, open: 0, high: 0, low: 0, chg: 0, chgPct: 0, vol, bid: [], ask: [], session: "CONT" };
}

function area(tile: { readonly width: number; readonly height: number }): number {
  return tile.width * tile.height;
}

const META = new Map<string, SymbolMeta>([
  ["BANK1", { industry: "Ngân hàng", issueShares: BIG_SHARES }],
  ["BANK2", { industry: "Ngân hàng", issueShares: SMALL_SHARES }],
  ["TECH", { industry: "Công nghệ", issueShares: SMALL_SHARES }],
]);

describe("industryTreemap (F-22, R7)", () => {
  it("groups by industry, sizes by market cap and keeps tiles inside their group under the header", () => {
    const layout = industryTreemap({ quotes: [quoteOf("BANK1"), quoteOf("BANK2"), quoteOf("TECH")], meta: META, priceScaleOf: () => 0, size: SIZE });

    expect(layout.groups.map((group) => group.name)).toEqual(["Ngân hàng", "Công nghệ"]);
    const bank = layout.groups[0]!;
    const tech = layout.groups[1]!;
    expect(area(bank) / area(tech)).toBeCloseTo(BANK_TO_TECH);
    const bank1 = layout.tiles.find((tile) => tile.key === "BANK1")!;
    const bank2 = layout.tiles.find((tile) => tile.key === "BANK2")!;
    expect(area(bank1) / area(bank2)).toBeCloseTo(BANK1_TO_BANK2);
    expect(bank1.top).toBeGreaterThanOrEqual(bank.top + GROUP_HEADER_PX);
  });

  it("puts symbols without a company profile into Khác, sized by traded value", () => {
    const layout = industryTreemap({ quotes: [quoteOf("TECH"), quoteOf("NOPROF", SMALL_SHARES)], meta: META, priceScaleOf: () => 0, size: SIZE });
    expect(layout.groups.map((group) => group.name).toSorted()).toEqual(["Công nghệ", OTHER_INDUSTRY].toSorted());
    expect(layout.tiles.map((tile) => tile.key).toSorted()).toEqual(["NOPROF", "TECH"]);
  });
});

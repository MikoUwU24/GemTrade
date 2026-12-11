import { describe, expect, it } from "vitest";

import { NEWS_PAGE_LIMIT_MAX, newsItemSchema, newsListQuerySchema, newsSourceUpdateSchema } from "./news.js";

describe("news contract (F-29)", () => {
  it("defaults to the vn region and 20 items", () => {
    expect(newsListQuerySchema.parse({})).toEqual({ region: "vn", limit: 20 });
  });

  it("upper-cases and trims the symbol filter", () => {
    expect(newsListQuerySchema.parse({ symbol: " fpt " }).symbol).toBe("FPT");
  });

  it("refuses an unknown region and a limit above the maximum", () => {
    expect(newsListQuerySchema.safeParse({ region: "cn" }).success).toBe(false);
    expect(newsListQuerySchema.safeParse({ limit: String(NEWS_PAGE_LIMIT_MAX + 1) }).success).toBe(false);
  });

  it("reads watchlist only as the literal strings true or false", () => {
    expect(newsListQuerySchema.parse({ watchlist: "true" }).watchlist).toBe("true");
    expect(newsListQuerySchema.safeParse({ watchlist: "yes" }).success).toBe(false);
  });

  it("accepts only the enabled flag when updating a source", () => {
    expect(newsSourceUpdateSchema.parse({ enabled: false })).toEqual({ enabled: false });
    expect(newsSourceUpdateSchema.safeParse({}).success).toBe(false);
  });

  it("accepts only http(s) item links", () => {
    const base = {
      id: "1",
      source: { id: "s", name: "S" },
      region: "vn",
      title: "T",
      summary: "",
      language: "vi",
      publishedAt: "2030-03-08T03:00:00.000Z",
      symbols: [],
    };
    expect(newsItemSchema.safeParse({ ...base, url: "https://news.test/a" }).success).toBe(true);
    expect(newsItemSchema.safeParse({ ...base, url: "javascript:alert(1)" }).success).toBe(false);
  });
});

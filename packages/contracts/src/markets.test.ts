import { describe, expect, it } from "vitest";

import { createAlertRequestSchema } from "./alerts.js";
import { backtestSymbolUniverseSchema } from "./backtest.js";
import { blogPostCreateSchema } from "./blog.js";
import { chartLayoutSchema, DEFAULT_CHART_LAYOUT } from "./chart-layout.js";
import { foreignFlowSchema } from "./foreign.js";
import { barsQuerySchema, instrumentsQuerySchema } from "./market.js";
import { tickSchema } from "./market-data.js";
import {
  CURRENCIES,
  CURRENCY_MINOR_DIGITS,
  FRESHNESS_CLASSES,
  freshnessSchema,
  MARKET_CURRENCY,
  MARKET_SUFFIX,
  MARKET_TIME_ZONE,
  MARKETS,
  marketStatusSchema,
  splitMarketSymbol,
  SYMBOL_MAX_LENGTH,
  WALLET_CURRENCIES,
} from "./markets.js";
import { newsListQuerySchema } from "./news.js";
import { cwScreenQuerySchema } from "./screener.js";
import { orderPlaceBodySchema } from "./trading.js";
import { watchlistWriteSchema } from "./watchlist.js";
import { channelSchema, userEventSchema } from "./ws.js";

const VALID_LENGTH = 24;
const OVER_LENGTH = 25;
const SYMBOL_24 = "A".repeat(VALID_LENGTH);
const SYMBOL_25 = "A".repeat(OVER_LENGTH);

describe("markets and currencies", () => {
  it("defines supported markets, currencies, timezones and minor digits", () => {
    expect(MARKETS).toEqual(["vn", "us"]);
    expect(CURRENCIES).toEqual(["VND", "USD", "EUR", "GBP", "JPY"]);
    expect(WALLET_CURRENCIES).toEqual(["USD", "EUR", "GBP", "JPY"]);
    expect(MARKET_CURRENCY).toEqual({ vn: "VND", us: "USD" });
    expect(MARKET_TIME_ZONE).toEqual({ vn: "Asia/Ho_Chi_Minh", us: "America/New_York" });
    expect(CURRENCY_MINOR_DIGITS).toEqual({ VND: 0, USD: 2, EUR: 2, GBP: 2, JPY: 0 });
    expect(MARKET_SUFFIX).toEqual({ us: "US" });
    expect(SYMBOL_MAX_LENGTH).toBe(VALID_LENGTH);
  });

  it.each([
    ["AAPL.US", { root: "AAPL", market: "us" }],
    ["BRK.B.US", { root: "BRK.B", market: "us" }],
    ["FPT", { root: "FPT", market: "vn" }],
    ["VN30F1M", { root: "VN30F1M", market: "vn" }],
    ["E1VFVN30", { root: "E1VFVN30", market: "vn" }],
    ["BRK.B", { root: "BRK.B", market: "vn" }],
    [".US", { root: ".US", market: "vn" }],
    ["AAPL.", { root: "AAPL.", market: "vn" }],
    ["ABC.__proto__", { root: "ABC.__proto__", market: "vn" }],
    ["ABC.constructor", { root: "ABC.constructor", market: "vn" }],
  ])("splits %s on the last known suffix", (symbol, expected) => {
    expect(splitMarketSymbol(symbol)).toEqual(expected);
  });

  it("validates freshness and market status schemas", () => {
    expect(FRESHNESS_CLASSES).toEqual(["realtime", "delayed", "lost"]);
    expect(freshnessSchema.parse({ class: "delayed", asOf: "2026-12-12T15:00:00.000Z" })).toEqual({
      class: "delayed",
      asOf: "2026-12-12T15:00:00.000Z",
    });
    expect(freshnessSchema.safeParse({ class: "stale", asOf: "2026-12-12T15:00:00.000Z" }).success).toBe(false);
    expect(marketStatusSchema.parse({ market: "us", status: "degraded" })).toEqual({
      market: "us",
      status: "degraded",
    });
    expect(marketStatusSchema.safeParse({ market: "eu", status: "open" }).success).toBe(false);
  });
});

describe("ws dotted/dashed symbols", () => {
  it("accepts dotted and dashed symbols in WS channels", () => {
    expect(channelSchema.safeParse("q:BRK.B.US").success).toBe(true);
    expect(channelSchema.safeParse("q:BRK-B.US").success).toBe(true);
    expect(channelSchema.safeParse("bar:AAPL.US:1m").success).toBe(true);
    expect(channelSchema.safeParse("bar15:AAPL.US").success).toBe(true);
    expect(channelSchema.safeParse("q:AAPL US").success).toBe(false);
  });
});

describe("chart, news and channel symbols", () => {
  it.each(["AAPL.US", "BRK.B.US", "BRK-B.US", SYMBOL_24])("accepts %s in layouts, events and news", (symbol) => {
    const layout = { ...DEFAULT_CHART_LAYOUT, compare: [symbol] };
    expect(chartLayoutSchema.parse(layout)).toEqual(layout);
    const event = { evt: "chart_layout_changed", id: symbol, version: 1 };
    expect(userEventSchema.parse(event)).toEqual(event);
    expect(newsListQuerySchema.parse({ symbol: symbol.toLowerCase() }).symbol).toBe(symbol);
  });

  it.each([SYMBOL_25, ".US", "AAPL.", "BRK..B.US", "AAPL/US", "AAPL US", "AAPL:US"])(
    "rejects %s in layouts, events and news",
    (symbol) => {
      expect(chartLayoutSchema.safeParse({ ...DEFAULT_CHART_LAYOUT, compare: [symbol] }).success).toBe(false);
      expect(userEventSchema.safeParse({ evt: "chart_layout_changed", id: symbol, version: 1 }).success).toBe(false);
      expect(newsListQuerySchema.safeParse({ symbol }).success).toBe(false);
    },
  );

  it.each(["q", "bar", "bar15", "idx"])("enforces the symbol limit on %s channels", (channel) => {
    const suffix = channel === "bar" ? ":1m" : "";
    expect(channelSchema.safeParse(`${channel}:${SYMBOL_24}${suffix}`).success).toBe(true);
    expect(channelSchema.safeParse(`${channel}:${SYMBOL_25}${suffix}`).success).toBe(false);
  });
});

describe("unified symbol length limit", () => {
  it("accepts 24-char symbols and rejects 25-char symbols across market & user schemas", () => {
    expect(barsQuerySchema.safeParse({ symbol: SYMBOL_24 }).success).toBe(true);
    expect(barsQuerySchema.safeParse({ symbol: SYMBOL_25 }).success).toBe(false);

    expect(instrumentsQuerySchema.safeParse({ q: SYMBOL_24 }).success).toBe(true);
    expect(instrumentsQuerySchema.safeParse({ q: SYMBOL_25 }).success).toBe(false);

    expect(watchlistWriteSchema.safeParse({ name: "US", symbols: [SYMBOL_24] }).success).toBe(true);
    expect(watchlistWriteSchema.safeParse({ name: "US", symbols: [SYMBOL_25] }).success).toBe(false);

    const alertCondition = { all: [{ left: { kind: "price" }, op: ">", right: { kind: "const", value: 100 } }] };
    expect(
      createAlertRequestSchema.safeParse({ symbol: SYMBOL_24, timeframe: "1D", condition: alertCondition, mode: "once" })
        .success,
    ).toBe(true);
    expect(
      createAlertRequestSchema.safeParse({ symbol: SYMBOL_25, timeframe: "1D", condition: alertCondition, mode: "once" })
        .success,
    ).toBe(false);

    expect(backtestSymbolUniverseSchema.safeParse({ kind: "symbol", symbol: SYMBOL_24 }).success).toBe(true);
    expect(backtestSymbolUniverseSchema.safeParse({ kind: "symbol", symbol: SYMBOL_25 }).success).toBe(false);
  });

  it("accepts 24-char symbols and rejects 25-char symbols across blog, foreign, feed, screener & trading", () => {
    const basePost = { title: "T", slug: "s", summary: "S", category: "guide", bodyMd: "B", coverImageId: null };
    expect(blogPostCreateSchema.safeParse({ ...basePost, symbols: [SYMBOL_24] }).success).toBe(true);
    expect(blogPostCreateSchema.safeParse({ ...basePost, symbols: [SYMBOL_25] }).success).toBe(false);

    const baseFlow = {
      ts: 1,
      buyVolume: 1,
      buyValue: 1,
      sellVolume: 1,
      sellValue: 1,
      netVolume: 0,
      netValue: 0,
      roomRemaining: null,
    };
    expect(foreignFlowSchema.safeParse({ ...baseFlow, symbol: SYMBOL_24 }).success).toBe(true);
    expect(foreignFlowSchema.safeParse({ ...baseFlow, symbol: SYMBOL_25 }).success).toBe(false);

    const baseTick = { v: 1, src: "y", ts: 1, px: 100, vol: 1, side: "B" };
    expect(tickSchema.safeParse({ ...baseTick, sym: SYMBOL_24 }).success).toBe(true);
    expect(tickSchema.safeParse({ ...baseTick, sym: SYMBOL_25 }).success).toBe(false);

    expect(cwScreenQuerySchema.safeParse({ kind: "cw", underlying: SYMBOL_24 }).success).toBe(true);
    expect(cwScreenQuerySchema.safeParse({ kind: "cw", underlying: SYMBOL_25 }).success).toBe(false);

    const baseOrder = { clientOrderId: "c1", side: "buy", type: "MKT", quantity: 10 };
    expect(orderPlaceBodySchema.safeParse({ ...baseOrder, symbol: SYMBOL_24 }).success).toBe(true);
    expect(orderPlaceBodySchema.safeParse({ ...baseOrder, symbol: SYMBOL_25 }).success).toBe(false);
  });
});

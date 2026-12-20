import type { MarketBoardResponse, MarketOverviewResponse, MarketPageRow, PeriodReturns } from "@gemtrade/contracts";

export const NO_RETURNS: PeriodReturns = {
  "1D": null, "5D": null, "1M": null, "3M": null, "6M": null, YTD: null, "1Y": null, "5Y": null, ALL: null,
};

export const VODAFONE: MarketPageRow = {
  symbol: "VOD.L",
  name: "Vodafone",
  sector: "Telecoms",
  price: 12_345,
  previousClose: 12_000,
  change: 345,
  changePct: 2.875,
  volume: 1_500_000,
  tradedValueMinor: 185_175_000,
  priceScale: 2,
  freshness: "delayed",
  limit: null,
};

export const UNPRICED: MarketPageRow = {
  ...VODAFONE,
  symbol: "CPG.L",
  name: "Compass",
  price: null,
  previousClose: null,
  change: null,
  changePct: null,
  volume: null,
  tradedValueMinor: null,
  freshness: null,
};

export const LSE_OVERVIEW: MarketOverviewResponse = {
  market: "lse",
  sessionDate: "2026-12-18",
  inSession: false,
  degraded: false,
  index: { symbol: "FTSE.L", close: 1_012_345, priceScale: 2, returns: { ...NO_RETURNS, "1D": 0.5, "1M": -1.25 } },
  breadth: { up: 61, down: 34, unchanged: 3, limitUp: null, limitDown: null },
  movers: { gainers: [VODAFONE], losers: [], value: [VODAFONE] },
  heatmap: [{ sector: "Telecoms", tradedValueMinor: 185_175_000, rows: [VODAFONE] }],
};

export const LSE_BOARD: MarketBoardResponse = {
  market: "lse",
  page: 1,
  pageCount: 2,
  total: 98,
  sectors: ["Banks", "Telecoms"],
  rows: [UNPRICED, VODAFONE],
};

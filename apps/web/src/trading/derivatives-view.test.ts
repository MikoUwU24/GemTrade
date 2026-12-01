import type { DerivativesAccountDetail, FuturesRuleParams } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { buildDerivativesView } from "./derivatives-view";

const VN30F_RULES: FuturesRuleParams = {
  lotSize: 1,
  tickSizes: [{ minPrice: 0, tick: 1 }],
  bandBps: 700,
  initialMarginBps: 1_700,
  feePerContract: 20_000,
  taxBps: 5,
  marginWarnBps: 8_000,
  marginLiquidateBps: 9_000,
};

const CONTRACT_SYMBOL = "41I1GC000";
const CONTRACTS = new Map([[CONTRACT_SYMBOL, { vndPerPriceUnit: 10_000, priceScale: 1 }]]);

const AT_S7_02_CASH = 60_000_000;
const AVG_PRICE = 13_000;
const LIVE_MARK_WARN = 13_200;
const LIVE_MARK_LIQUIDATE = 14_000;
const VN30_INDEX = 131_234;
const EXPECTED_WARN_UTIL_BPS = 8_014;
const EXPECTED_WARN_NET_ASSET = 56_000_000;
const EXPECTED_WARN_MARGIN_IN_USE = 44_880_000;
const EXPECTED_WARN_MARGIN_AVAILABLE = 11_120_000;
const EXPECTED_WARN_UNREALIZED_PNL = -4_000_000;
const EXPECTED_BASIS_POINTS = 7.7;
const EXPECTED_LIQ_UTIL_BPS = 11_900;
const SHORT_TWO = -2;
const LONG_TWO = 2;

function makeDetail(
  overrides: Partial<DerivativesAccountDetail> = {},
): DerivativesAccountDetail {
  return {
    kind: "derivatives",
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    status: "active",
    periodNo: 1,
    initialCash: 500_000_000,
    cash: { balance: AT_S7_02_CASH },
    margin: {
      netAsset: AT_S7_02_CASH,
      unrealizedPnl: 0,
      marginInUse: 44_200_000,
      marginAvailable: 15_800_000,
    },
    positions: [
      {
        symbol: CONTRACT_SYMBOL,
        netQuantity: SHORT_TWO,
        avgPrice: AVG_PRICE,
        lastSettlePrice: null,
        markPrice: AVG_PRICE,
        unrealizedPnl: 0,
      },
    ],
    ...overrides,
  };
}

describe("buildDerivativesView AT-S7-02 warn & basis", () => {
  it("recomputes AT-S7-02 warn utilization, unrealized P&L, and basis from live mark and VN30", () => {
    const view = buildDerivativesView({
      detail: makeDetail(),
      liveMarks: new Map([[CONTRACT_SYMBOL, LIVE_MARK_WARN]]),
      vn30: VN30_INDEX,
      rules: VN30F_RULES,
      contracts: CONTRACTS,
    });

    expect(view.summary).toEqual({
      netAsset: EXPECTED_WARN_NET_ASSET,
      marginInUse: EXPECTED_WARN_MARGIN_IN_USE,
      marginAvailable: EXPECTED_WARN_MARGIN_AVAILABLE,
      utilizationBps: EXPECTED_WARN_UTIL_BPS,
      level: "warn",
    });

    expect(view.rows).toEqual([
      {
        symbol: CONTRACT_SYMBOL,
        netQuantity: SHORT_TWO,
        avgPrice: AVG_PRICE,
        lastSettlePrice: null,
        markPrice: LIVE_MARK_WARN,
        unrealizedPnl: EXPECTED_WARN_UNREALIZED_PNL,
        basis: EXPECTED_BASIS_POINTS,
        priceScale: 1,
      },
    ]);
  });
});

describe("buildDerivativesView risk thresholds", () => {
  it("classifies liquidate and insolvent risk levels using trading-core thresholds", () => {
    const liquidateView = buildDerivativesView({
      detail: makeDetail(),
      liveMarks: new Map([[CONTRACT_SYMBOL, LIVE_MARK_LIQUIDATE]]),
      vn30: null,
      rules: VN30F_RULES,
      contracts: CONTRACTS,
    });

    expect(liquidateView.summary.utilizationBps).toBe(EXPECTED_LIQ_UTIL_BPS);
    expect(liquidateView.summary.level).toBe("liquidate");
    expect(liquidateView.rows[0]?.basis).toBeNull();

    const insolventView = buildDerivativesView({
      detail: makeDetail({ cash: { balance: 10_000_000 } }),
      liveMarks: new Map([[CONTRACT_SYMBOL, LIVE_MARK_LIQUIDATE]]),
      vn30: null,
      rules: VN30F_RULES,
      contracts: CONTRACTS,
    });

    expect(insolventView.summary.utilizationBps).toBeNull();
    expect(insolventView.summary.level).toBe("insolvent");
  });
});

describe("buildDerivativesView settlement & empty positions", () => {
  it("uses lastSettlePrice as P&L reference when present and falls back to server markPrice", () => {
    const lastSettlePrice = 13_100;
    const serverMark = 13_200;
    const expectedPnl = 2_000_000;
    const view = buildDerivativesView({
      detail: makeDetail({
        positions: [
          {
            symbol: CONTRACT_SYMBOL,
            netQuantity: LONG_TWO,
            avgPrice: AVG_PRICE,
            lastSettlePrice,
            markPrice: serverMark,
            unrealizedPnl: expectedPnl,
          },
        ],
      }),
      liveMarks: new Map(),
      vn30: VN30_INDEX,
      rules: VN30F_RULES,
      contracts: CONTRACTS,
    });

    expect(view.rows[0]).toMatchObject({
      netQuantity: LONG_TWO,
      lastSettlePrice,
      markPrice: serverMark,
      unrealizedPnl: expectedPnl,
      basis: EXPECTED_BASIS_POINTS,
    });
  });
});

describe("buildDerivativesView empty positions", () => {
  it("returns empty rows and ok summary when there are no positions", () => {
    const view = buildDerivativesView({
      detail: makeDetail({
        positions: [],
        margin: {
          netAsset: AT_S7_02_CASH,
          unrealizedPnl: 0,
          marginInUse: 0,
          marginAvailable: AT_S7_02_CASH,
        },
      }),
      liveMarks: new Map(),
      vn30: VN30_INDEX,
      rules: VN30F_RULES,
      contracts: CONTRACTS,
    });

    expect(view.rows).toEqual([]);
    expect(view.summary).toEqual({
      netAsset: AT_S7_02_CASH,
      marginInUse: 0,
      marginAvailable: AT_S7_02_CASH,
      utilizationBps: 0,
      level: "ok",
    });
  });
});

describe("buildDerivativesView open-order margin (empty positions)", () => {
  it("preserves open-order margin when there are no open positions", () => {
    const openOrderMargin = 22_100_000;
    const expectedAvailable = AT_S7_02_CASH - openOrderMargin;
    const expectedUtilBps = 3_683;
    const view = buildDerivativesView({
      detail: makeDetail({
        positions: [],
        margin: {
          netAsset: AT_S7_02_CASH,
          unrealizedPnl: 0,
          marginInUse: openOrderMargin,
          marginAvailable: expectedAvailable,
        },
      }),
      liveMarks: new Map(),
      vn30: VN30_INDEX,
      rules: VN30F_RULES,
      contracts: CONTRACTS,
    });

    expect(view.rows).toEqual([]);
    expect(view.summary).toEqual({
      netAsset: AT_S7_02_CASH,
      marginInUse: openOrderMargin,
      marginAvailable: expectedAvailable,
      utilizationBps: expectedUtilBps,
      level: "ok",
    });
  });
});

describe("buildDerivativesView open-order margin (with positions)", () => {
  it("recomputes position margin and netAsset from live marks while preserving open-order margin", () => {
    const serverPositionMargin = 44_200_000;
    const openOrderMargin = 22_100_000;
    const serverTotalMargin = serverPositionMargin + openOrderMargin;
    const expectedTotalLiveMargin = EXPECTED_WARN_MARGIN_IN_USE + openOrderMargin;
    const expectedAvailable = EXPECTED_WARN_NET_ASSET - expectedTotalLiveMargin;
    const expectedUtilBps = 11_960;

    const view = buildDerivativesView({
      detail: makeDetail({
        margin: {
          netAsset: AT_S7_02_CASH,
          unrealizedPnl: 0,
          marginInUse: serverTotalMargin,
          marginAvailable: AT_S7_02_CASH - serverTotalMargin,
        },
      }),
      liveMarks: new Map([[CONTRACT_SYMBOL, LIVE_MARK_WARN]]),
      vn30: VN30_INDEX,
      rules: VN30F_RULES,
      contracts: CONTRACTS,
    });

    expect(view.summary).toEqual({
      netAsset: EXPECTED_WARN_NET_ASSET,
      marginInUse: expectedTotalLiveMargin,
      marginAvailable: expectedAvailable,
      utilizationBps: expectedUtilBps,
      level: "liquidate",
    });
  });
});

import { describe, expect, it } from "vitest";

import { problemCodeSchema } from "./market.js";
import {
  accountDetailSchema,
  INITIAL_CASH_BY_KIND,
  isContinuousFuturesAlias,
  orderPlaceBodySchema,
  positionSchema,
} from "./trading.js";
import { userEventSchema } from "./ws.js";

const SAMPLE_UUID = "3f6c1c52-8a58-4a42-9c1e-2f4f0c1d9a11";
const OVER_LIMIT_ID_LENGTH = 65;
const VALID_LO_ORDER = {
  clientOrderId: "c-1",
  symbol: "fpt",
  side: "buy" as const,
  type: "LO" as const,
  quantity: 100,
  limitPrice: 44500,
};

describe("orderPlaceBodySchema", () => {
  it("LO requires limitPrice and other types forbid it", () => {
    const base = { clientOrderId: "c-1", symbol: "fpt", side: "buy", quantity: 100 };
    expect(orderPlaceBodySchema.parse({ ...base, type: "LO", limitPrice: 44500 }).symbol).toBe(
      "FPT",
    );
    expect(orderPlaceBodySchema.safeParse({ ...base, type: "LO" }).success).toBe(false);
    expect(
      orderPlaceBodySchema.safeParse({ ...base, type: "MKT", limitPrice: 44500 }).success,
    ).toBe(false);
  });

  it("clientOrderId allows [A-Za-z0-9_-]{1,64} only", () => {
    expect(orderPlaceBodySchema.safeParse({ ...VALID_LO_ORDER, clientOrderId: "a b" }).success).toBe(
      false,
    );
    expect(
      orderPlaceBodySchema.safeParse({
        ...VALID_LO_ORDER,
        clientOrderId: "x".repeat(OVER_LIMIT_ID_LENGTH),
      }).success,
    ).toBe(false);
  });
});

describe("reserved conditional client ids", () => {
  it("rejects a user clientOrderId with the matcher's cond- prefix and keeps other ids", () => {
    expect(orderPlaceBodySchema.safeParse({ ...VALID_LO_ORDER, clientOrderId: "cond-1234" }).success).toBe(false);
    expect(orderPlaceBodySchema.safeParse({ ...VALID_LO_ORDER, clientOrderId: "condor-1" }).success).toBe(true);
  });
});

describe("FX user events", () => {
  it("fx_order_changed is a valid user event with an FX order status", () => {
    expect(
      userEventSchema.parse({ evt: "fx_order_changed", id: SAMPLE_UUID, status: "expired" }).evt,
    ).toBe("fx_order_changed");
    expect(userEventSchema.safeParse({ evt: "fx_order_changed", id: SAMPLE_UUID, status: "rejected" }).success).toBe(false);
  });
});

describe("trading ws & problem codes", () => {
  it("order_changed is a valid user event", () => {
    expect(
      userEventSchema.parse({ evt: "order_changed", id: SAMPLE_UUID, status: "filled" }).evt,
    ).toBe("order_changed");
  });

  it("problem codes include the 13 S5 trading codes", () => {
    expect(problemCodeSchema.options).toEqual(
      expect.arrayContaining([
        "ORDER_SESSION_CLOSED",
        "ORDER_TYPE_PHASE_MISMATCH",
        "ORDER_PRICE_TICK_INVALID",
        "ORDER_PRICE_OUT_OF_BAND",
        "ORDER_QUANTITY_LOT_INVALID",
        "ORDER_CASH_INSUFFICIENT",
        "ORDER_POSITION_INSUFFICIENT",
        "ORDER_INSTRUMENT_NOT_TRADABLE",
        "ORDER_PRICE_LIMITS_UNAVAILABLE",
        "ORDER_STATUS_NOT_CANCELLABLE",
        "ORDER_IDEMPOTENCY_KEY_REUSED",
        "ACCOUNT_STATUS_INACTIVE",
        "ACCOUNT_LOCK_TIMEOUT",
      ]),
    );
  });

  it("initial cash per kind follows BR-30 and BR-188", () => {
    expect(INITIAL_CASH_BY_KIND).toEqual({ base: 1_000_000_000, derivatives: 500_000_000, international: 10_000_000 });
  });

  it("problem codes include the 5 S6 codes", () => {
    expect(problemCodeSchema.options).toEqual(
      expect.arrayContaining([
        "ORDER_MARGIN_INSUFFICIENT",
        "ORDER_TYPE_NOT_SUPPORTED",
        "ORDER_CONTRACT_UNRESOLVED",
        "ACCOUNT_RESET_TOO_SOON",
        "JOB_ALREADY_RUNNING",
      ]),
    );
  });

  it("isContinuousFuturesAlias knows VN30F1M and VN30F2M only", () => {
    expect(
      ["VN30F1M", "VN30F2M", "41I1GC000", "VN30F1Q"].map((symbol) =>
        isContinuousFuturesAlias(symbol),
      ),
    ).toEqual([true, true, false, false]);
  });
});

describe("S6 account detail & position DTOs", () => {
  it("account detail is a union on kind; derivatives cash may be negative", () => {
    const baseDetail = {
      kind: "base" as const,
      id: SAMPLE_UUID,
      status: "active" as const,
      periodNo: 1,
      initialCash: 1_000_000_000,
      cash: { available: 1_000_000_000, held: 0 },
      positions: [],
    };
    const derivativesDetail = {
      kind: "derivatives" as const,
      id: SAMPLE_UUID,
      status: "active" as const,
      periodNo: 1,
      initialCash: 500_000_000,
      cash: { balance: -1 },
      margin: { netAsset: -1, unrealizedPnl: 0, marginInUse: 0, marginAvailable: -1 },
      positions: [],
    };
    expect(accountDetailSchema.parse(baseDetail).kind).toBe("base");
    expect(accountDetailSchema.parse(derivativesDetail).kind).toBe("derivatives");
    expect(accountDetailSchema.safeParse({ ...derivativesDetail, kind: "base" }).success).toBe(false);
  });

  it("a position carries its pending lots with T+2 dates", () => {
    const parsed = positionSchema.parse({
      symbol: "FPT",
      kind: "stock",
      instrumentStatus: "listed",
      available: 100,
      held: 0,
      pending: 100,
      pendingLots: [{ quantity: 100, availableOn: "2030-01-09" }],
      avgCost: 45_000,
      lastClose: 45_500,
      lastTradingDate: null,
    });
    expect(parsed.pendingLots).toEqual([{ quantity: 100, availableOn: "2030-01-09" }]);
  });
});

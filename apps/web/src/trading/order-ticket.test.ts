import type { Position, TradingInfo } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import {
  createTicketIdentity,
  estimateTicket,
  identityForAttempt,
  resolvedContractLabel,
  ticketKeyFor,
  validateTicket,
  type OrderTicket,
  type TicketContext,
} from "./order-ticket";

const HOSE_TICKS = [
  { minPrice: 0, tick: 10 },
  { minPrice: 10_000, tick: 50 },
  { minPrice: 50_000, tick: 100 },
] as const;

const STOCK_INFO: TradingInfo = {
  symbol: "FPT",
  contractSymbol: "FPT",
  kind: "stock",
  exchange: "HOSE",
  status: "listed",
  priceScale: 0,
  tradingDate: "2030-01-07",
  phase: "CONT",
  tradable: true,
  lastTradingDate: null,
  lotSize: 100,
  tickSizes: [...HOSE_TICKS],
  limits: { ref: 44_900, ceil: 48_000, floor: 41_800 },
  fees: { tradeFeeBps: 15, sellTaxBps: 10 },
  futures: null,
};

const FUTURES_INFO: TradingInfo = {
  symbol: "VN30F1M",
  contractSymbol: "41I1GC000",
  kind: "future",
  exchange: "HNX",
  status: "listed",
  priceScale: 1,
  tradingDate: "2030-01-07",
  phase: "CONT",
  tradable: true,
  lastTradingDate: "2030-01-17",
  lotSize: 1,
  tickSizes: [{ minPrice: 0, tick: 1 }],
  limits: { ref: 13_000, ceil: 13_910, floor: 12_090 },
  fees: null,
  futures: {
    vndPerPriceUnit: 10_000,
    initialMarginBps: 1_700,
    feePerContract: 20_000,
    taxBps: 5,
  },
};

const BASE_CONTEXT: TicketContext = {
  info: STOCK_INFO,
  cashAvailable: 1_000_000_000,
  position: undefined,
};

const BASE_POSITION: Position = {
  symbol: "FPT",
  kind: "stock",
  instrumentStatus: "listed",
  available: 100,
  held: 0,
  pending: 0,
  pendingLots: [],
  avgCost: 44_500,
  lastClose: 45_000,
  lastTradingDate: null,
};

describe("estimateTicket", () => {
  it("buy LO 100 @ 44,500 → value 4,450,000, fee 6,675, total 4,456,675", () => {
    const ticket: OrderTicket = { side: "buy", type: "LO", quantity: 100, price: 44_500 };
    expect(estimateTicket(ticket, BASE_CONTEXT)).toEqual({
      value: 4_450_000,
      fee: 6_675,
      tax: 0,
      total: 4_456_675,
    });
    expect(validateTicket(ticket, BASE_CONTEXT)).toEqual([]);
  });

  it("buy MKT 100 holds at the ceiling: total 4,807,200", () => {
    const ticket: OrderTicket = { side: "buy", type: "MKT", quantity: 100, price: null };
    expect(estimateTicket(ticket, BASE_CONTEXT)).toEqual({
      value: 4_800_000,
      fee: 7_200,
      tax: 0,
      total: 4_807_200,
    });
  });

  it("sell LO 100 @ 46,000 → fee 6,900, tax 4,600, total 4,588,500", () => {
    const ticket: OrderTicket = { side: "sell", type: "LO", quantity: 100, price: 46_000 };
    const context: TicketContext = { ...BASE_CONTEXT, position: BASE_POSITION };
    expect(estimateTicket(ticket, context)).toEqual({
      value: 4_600_000,
      fee: 6_900,
      tax: 4_600,
      total: 4_588_500,
    });
  });

  it("futures LO 1 @ 1.300,0 estimates margin 22,100,000, fee 20,000, tax 11,050", () => {
    const ticket: OrderTicket = { side: "buy", type: "LO", quantity: 1, price: 13_000 };
    const context: TicketContext = { info: FUTURES_INFO, cashAvailable: 500_000_000, position: undefined };
    expect(estimateTicket(ticket, context)).toEqual({
      value: 130_000_000,
      fee: 20_000,
      tax: 11_050,
      total: 22_100_000,
    });
  });
});

describe("validateTicket & identity", () => {
  it.each<[string, Partial<OrderTicket>, string]>([
    ["lot", { quantity: 150 }, "Khối lượng phải là bội số của 100."],
    ["tick", { price: 44_520 }, "Giá phải theo bước 50 đ (ví dụ 44.500 hoặc 44.550)."],
    ["band", { price: 48_100 }, "Giá phải nằm trong khoảng sàn 41.800 – trần 48.000."],
  ])("%s validation", (_name, override, expectedMessage) => {
    const ticket: OrderTicket = { side: "buy", type: "LO", quantity: 100, price: 44_500, ...override };
    expect(validateTicket(ticket, BASE_CONTEXT)).toContain(expectedMessage);
  });

  it("selling shares that are still pending explains T+2", () => {
    const sell100: OrderTicket = { side: "sell", type: "LO", quantity: 100, price: 46_000 };
    const context: TicketContext = {
      ...BASE_CONTEXT,
      position: {
        ...BASE_POSITION,
        available: 0,
        pending: 100,
        pendingLots: [{ quantity: 100, availableOn: "2030-01-09" }],
      },
    };
    expect(validateTicket(sell100, context)).toEqual([
      "Chưa đủ cổ phiếu khả dụng: 100 cổ phiếu mua chờ về (T+2), khả dụng từ 09/01/2030.",
    ]);
  });

  it("selling more than available + pending does not blame T+2 (review M-3)", () => {
    const sell300: OrderTicket = { side: "sell", type: "LO", quantity: 300, price: 46_000 };
    const context: TicketContext = {
      ...BASE_CONTEXT,
      position: {
        ...BASE_POSITION,
        available: 0,
        pending: 100,
        pendingLots: [{ quantity: 100, availableOn: "2030-01-09" }],
      },
    };
    expect(validateTicket(sell300, context)).toEqual(["Số lượng khả dụng chỉ còn 0."]);
  });

  it("blocks closed session and phase-mismatched order types client-side (review M-2)", () => {
    const buyLo: OrderTicket = { side: "buy", type: "LO", quantity: 100, price: 44_500 };
    expect(validateTicket(buyLo, { ...BASE_CONTEXT, info: { ...BASE_CONTEXT.info, phase: "CLOSED" } })).toEqual([
      "Thị trường hiện đang đóng cửa.",
    ]);
    const buyAto: OrderTicket = { side: "buy", type: "ATO", quantity: 100, price: null };
    expect(validateTicket(buyAto, { ...BASE_CONTEXT, info: { ...BASE_CONTEXT.info, phase: "CONT" } })).toEqual([
      "Loại lệnh không hợp lệ trong phiên hiện tại.",
    ]);
  });
});

describe("ticket identity & labels", () => {
  it("resubmitting an unchanged ticket reuses its clientOrderId (Review Focus 5)", () => {
    const ticket: OrderTicket = { side: "buy", type: "LO", quantity: 100, price: 44_500 };
    const key = ticketKeyFor({ symbol: "FPT", ticket });
    const first = createTicketIdentity(key);
    expect(identityForAttempt(first, key).clientOrderId).toBe(first.clientOrderId);
    expect(
      identityForAttempt(first, ticketKeyFor({ symbol: "FPT", ticket: { ...ticket, quantity: 200 } })).clientOrderId,
    ).not.toBe(first.clientOrderId);
    expect(createTicketIdentity(key).clientOrderId).not.toBe(first.clientOrderId);
  });

  it("changing the attached exits of a retried buy gets a new clientOrderId (R3)", () => {
    const ticket: OrderTicket = { side: "buy", type: "LO", quantity: 100, price: 44_500 };
    const first = createTicketIdentity(ticketKeyFor({ symbol: "FPT", ticket }));
    const withStop = ticketKeyFor({ symbol: "FPT", ticket, exits: { stopLoss: { triggerPrice: 42_000, orderType: "MKT" } } });
    expect(identityForAttempt(first, withStop).clientOrderId).not.toBe(first.clientOrderId);
    expect(withStop).toBe(
      ticketKeyFor({ symbol: "FPT", ticket, exits: { stopLoss: { triggerPrice: 42_000, orderType: "MKT" } } }),
    );
  });

  it("the same ticket on another symbol gets a new clientOrderId (review M-6)", () => {
    const ticket: OrderTicket = { side: "buy", type: "LO", quantity: 1, price: 13_000 };
    const first = createTicketIdentity(ticketKeyFor({ symbol: "VN30F1M", ticket }));
    expect(identityForAttempt(first, ticketKeyFor({ symbol: "VN30F2M", ticket })).clientOrderId).not.toBe(
      first.clientOrderId,
    );
  });

  it("resolvedContractLabel shows alias → contract only for aliases", () => {
    expect(resolvedContractLabel(FUTURES_INFO)).toBe("VN30F1M → 41I1GC000");
    expect(resolvedContractLabel(STOCK_INFO)).toBeNull();
    expect(resolvedContractLabel({ ...FUTURES_INFO, symbol: "41I1GC000" })).toBeNull();
  });
});

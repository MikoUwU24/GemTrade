import type { Order, TradingInfo } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { problem, route } from "../auth/test-utils";
import { OrderForm } from "./OrderForm";
import type { TicketContext } from "./order-ticket";
import { ACCOUNT_ID, makeOrder, renderTrading } from "./trading-test-utils";

const SUBMIT_LABEL = "Đặt lệnh";
const QTY_LABEL = "Khối lượng";
const PRICE_LABEL = "Giá";
const ORDERS_PATH = `/accounts/${ACCOUNT_ID}/orders`;
const EXPECTED_ATTEMPTS = 2;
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

function setQtyAndPrice(quantity: string, price: string): void {
  fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: quantity } });
  fireEvent.change(screen.getByLabelText(PRICE_LABEL), { target: { value: price } });
}

afterEach(cleanup);

describe("OrderForm base", () => {
  it("submits a LO buy and shows the estimate", async () => {
    const posted: unknown[] = [];
    const order: Order = makeOrder();
    renderTrading(<OrderForm accountId={ACCOUNT_ID} symbol="FPT" context={BASE_CONTEXT} />, [
      route("POST", ORDERS_PATH, (options) => {
        posted.push(options?.body);
        return order;
      }),
    ]);

    setQtyAndPrice("100", "44500");
    expect(screen.getByText(/4\.456\.675/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ symbol: "FPT", side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 });
  });

  it("blocks an off-tick price with the tick message and sends nothing", async () => {
    const posted: unknown[] = [];
    renderTrading(<OrderForm accountId={ACCOUNT_ID} symbol="FPT" context={BASE_CONTEXT} />, [
      route("POST", ORDERS_PATH, (options) => {
        posted.push(options?.body);
        return makeOrder();
      }),
    ]);

    setQtyAndPrice("100", "44520");
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    await waitFor(() =>
      expect(screen.getByText("Giá phải theo bước 50 đ (ví dụ 44.500 hoặc 44.550).")).toBeTruthy(),
    );
    expect(posted).toHaveLength(0);
  });
});

describe("OrderForm T+2 error", () => {
  it("shows the T+2 message when the API answers ORDER_POSITION_INSUFFICIENT for a pending position", async () => {
    const context: TicketContext = {
      ...BASE_CONTEXT,
      position: {
        symbol: "FPT",
        kind: "stock",
        instrumentStatus: "listed",
        available: 100,
        held: 0,
        pending: 100,
        pendingLots: [{ quantity: 100, availableOn: "2030-01-09" }],
        avgCost: 44_500,
        lastClose: 45_000,
        lastTradingDate: null,
      },
    };
    renderTrading(<OrderForm accountId={ACCOUNT_ID} symbol="FPT" context={context} />, [
      route("POST", ORDERS_PATH, () => problem("ORDER_POSITION_INSUFFICIENT")),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Bán" }));
    setQtyAndPrice("100", "46000");
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    await waitFor(() =>
      expect(
        screen.getByText("Chưa đủ cổ phiếu khả dụng: 100 cổ phiếu mua chờ về (T+2), khả dụng từ 09/01/2030."),
      ).toBeTruthy(),
    );
  });
});

describe("OrderForm retry", () => {
  it("a network error then retry sends the same clientOrderId", async () => {
    const ids: string[] = [];
    let attempt = 0;
    const order = makeOrder();
    renderTrading(<OrderForm accountId={ACCOUNT_ID} symbol="FPT" context={BASE_CONTEXT} />, [
      route("POST", ORDERS_PATH, (options) => {
        const payload = options?.body as { clientOrderId: string };
        ids.push(payload.clientOrderId);
        attempt += 1;
        if (attempt === 1) throw new Error("network");
        return order;
      }),
    ]);

    setQtyAndPrice("100", "44500");
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));
    await waitFor(() => expect(ids).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));
    await waitFor(() => expect(ids).toHaveLength(EXPECTED_ATTEMPTS));
    expect(ids[0]).toBe(ids[1]);
  });
});

describe("OrderForm futures", () => {
  it("picking VN30F1M on the derivatives account shows the resolved contract and only LO/MKT", () => {
    const context: TicketContext = { info: FUTURES_INFO, cashAvailable: 500_000_000, position: undefined };
    renderTrading(
      <OrderForm accountId="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" symbol="VN30F1M" context={context} />,
      [],
    );

    expect(screen.getByText(/VN30F1M → 41I1GC000/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "ATO" })).toBeNull();
    expect(screen.queryByRole("button", { name: "ATC" })).toBeNull();

    setQtyAndPrice("1", "1300.0");

    expect(screen.getByText(/22\.100\.000/)).toBeTruthy();
    expect(screen.getByText(/20\.000/)).toBeTruthy();
    expect(screen.getByText(/11\.050/)).toBeTruthy();
  });
});

import type { Order, TradingInfo } from "@gemtrade/contracts";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { problem, route } from "../auth/test-utils";
import { InitialSideContext } from "./initial-side";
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setBrowserOnline(isOnline: boolean): void {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(isOnline);
  window.dispatchEvent(new Event(isOnline ? "online" : "offline"));
}

describe("OrderForm attached exits (R3)", () => {
  it("sends exits.stopLoss with a buy when the kèm theo section is filled", async () => {
    const posted: unknown[] = [];
    renderTrading(<OrderForm accountId={ACCOUNT_ID} accountKind="base" symbol="FPT" context={BASE_CONTEXT} />, [
      route("POST", ORDERS_PATH, (options) => {
        posted.push(options?.body);
        return makeOrder();
      }),
    ]);
    setQtyAndPrice("100", "44.500");
    fireEvent.click(screen.getByRole("button", { name: "Cắt lỗ / Chốt lời kèm theo" }));
    fireEvent.click(screen.getByLabelText("Cắt lỗ"));
    fireEvent.change(screen.getByLabelText("Giá kích hoạt cắt lỗ"), { target: { value: "42.000" } });
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ side: "buy", exits: { stopLoss: { triggerPrice: 42_000, orderType: "MKT" } } });
  });

  it("offers no exits on the sell side", () => {
    renderTrading(<OrderForm accountId={ACCOUNT_ID} accountKind="base" symbol="FPT" context={BASE_CONTEXT} />, []);
    fireEvent.click(screen.getByRole("button", { name: "Bán" }));
    expect(screen.queryByRole("button", { name: "Cắt lỗ / Chốt lời kèm theo" })).toBeNull();
  });

  it("opens on the side the S shortcut asked for (F-28)", () => {
    renderTrading(
      <InitialSideContext.Provider value="sell">
        <OrderForm accountId={ACCOUNT_ID} accountKind="base" symbol="FPT" context={BASE_CONTEXT} />
      </InitialSideContext.Provider>,
      [],
    );
    expect(screen.getByRole("button", { name: "Bán" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("OrderForm base", () => {
  it("submits a LO buy and shows the estimate", async () => {
    const posted: unknown[] = [];
    const order: Order = makeOrder();
    renderTrading(<OrderForm accountId={ACCOUNT_ID} accountKind="base" symbol="FPT" context={BASE_CONTEXT} />, [
      route("POST", ORDERS_PATH, (options) => {
        posted.push(options?.body);
        return order;
      }),
    ]);

    setQtyAndPrice("100", "44.500");
    expect(screen.getByText(/4\.456\.675/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ symbol: "FPT", side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 });
  });

  it("blocks an off-tick price with the tick message and sends nothing", async () => {
    const posted: unknown[] = [];
    renderTrading(<OrderForm accountId={ACCOUNT_ID} accountKind="base" symbol="FPT" context={BASE_CONTEXT} />, [
      route("POST", ORDERS_PATH, (options) => {
        posted.push(options?.body);
        return makeOrder();
      }),
    ]);

    setQtyAndPrice("100", "44.520");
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
    renderTrading(<OrderForm accountId={ACCOUNT_ID} accountKind="base" symbol="FPT" context={context} />, [
      route("POST", ORDERS_PATH, () => problem("ORDER_POSITION_INSUFFICIENT")),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Bán" }));
    setQtyAndPrice("100", "46.000");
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
    renderTrading(<OrderForm accountId={ACCOUNT_ID} accountKind="base" symbol="FPT" context={BASE_CONTEXT} />, [
      route("POST", ORDERS_PATH, (options) => {
        const payload = options?.body as { clientOrderId: string };
        ids.push(payload.clientOrderId);
        attempt += 1;
        if (attempt === 1) throw new Error("network");
        return order;
      }),
    ]);

    setQtyAndPrice("100", "44.500");
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));
    await waitFor(() => expect(ids).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));
    await waitFor(() => expect(ids).toHaveLength(EXPECTED_ATTEMPTS));
    expect(ids[0]).toBe(ids[1]);
  });
});

const DERIV_ACCOUNT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ignoreSymbol = (): void => undefined;
const FUTURES_CONTEXT: TicketContext = { info: FUTURES_INFO, cashAvailable: 500_000_000, position: undefined };

describe("OrderForm futures", () => {
  it("picking VN30F1M on the derivatives account shows the resolved contract and only LO/MKT", () => {
    renderTrading(
      <OrderForm accountId={DERIV_ACCOUNT_ID} accountKind="derivatives" symbol="VN30F1M" context={FUTURES_CONTEXT} onSelectSymbol={ignoreSymbol} />,
      [],
    );

    expect(screen.getByText(/VN30F1M → 41I1GC000/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "VN30F2M" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "ATO" })).toBeNull();
    expect(screen.queryByRole("button", { name: "ATC" })).toBeNull();

    setQtyAndPrice("1", "1.300,0");

    expect(screen.getByText(/22\.100\.000/)).toBeTruthy();
    expect(screen.getByText(/20\.000/)).toBeTruthy();
    expect(screen.getByText(/11\.050/)).toBeTruthy();
  });

  it("shows the reference strip in points and posts the typed 1.300,0 as 13000", async () => {
    const posted: unknown[] = [];
    renderTrading(
      <OrderForm accountId={DERIV_ACCOUNT_ID} accountKind="derivatives" symbol="VN30F1M" context={FUTURES_CONTEXT} />,
      [route("POST", `/accounts/${DERIV_ACCOUNT_ID}/orders`, (options) => {
        posted.push(options?.body);
        return makeOrder({ accountId: DERIV_ACCOUNT_ID, symbol: "41I1GC000", requestedSymbol: "VN30F1M", limitPrice: 13_000, quantity: 1 });
      })],
    );
    expect(screen.getByText("Trần 1.391,0")).toBeTruthy();
    expect(screen.getByText("Sàn 1.209,0")).toBeTruthy();

    setQtyAndPrice("1", "1.300,0");
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ symbol: "VN30F1M", quantity: 1, limitPrice: 13_000 });
  });
});

describe("OrderForm futures attached exits (FR1)", () => {
  it("shows attached exits on derivatives sell and sends buy-side exits (FR1)", async () => {
    const posted: unknown[] = [];
    renderTrading(
      <OrderForm accountId={DERIV_ACCOUNT_ID} accountKind="derivatives" symbol="VN30F1M" context={FUTURES_CONTEXT} />,
      [route("POST", `/accounts/${DERIV_ACCOUNT_ID}/orders`, (options) => {
        posted.push(options?.body);
        return makeOrder({ accountId: DERIV_ACCOUNT_ID, symbol: "41I1GC000", requestedSymbol: "VN30F1M", side: "sell", limitPrice: 13_000, quantity: 1 });
      })],
    );

    fireEvent.click(screen.getByRole("button", { name: "Bán" }));
    expect(screen.getByRole("button", { name: "Cắt lỗ / Chốt lời kèm theo" })).toBeTruthy();

    setQtyAndPrice("1", "1.300,0");
    fireEvent.click(screen.getByRole("button", { name: "Cắt lỗ / Chốt lời kèm theo" }));
    fireEvent.click(screen.getByLabelText("Cắt lỗ"));
    fireEvent.change(screen.getByLabelText("Giá kích hoạt cắt lỗ"), { target: { value: "1.320,0" } });
    fireEvent.click(screen.getByLabelText("Chốt lời"));
    fireEvent.change(screen.getByLabelText("Giá kích hoạt chốt lời"), { target: { value: "1.280,0" } });
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      symbol: "VN30F1M",
      side: "sell",
      quantity: 1,
      limitPrice: 13_000,
      exits: {
        stopLoss: { triggerPrice: 13_200, orderType: "MKT" },
        takeProfit: { triggerPrice: 12_800, orderType: "MKT" },
      },
    });
  });
});

describe("OrderForm futures validation", () => {
  it("an out-of-band futures price names the band in points", async () => {
    renderTrading(
      <OrderForm accountId={DERIV_ACCOUNT_ID} accountKind="derivatives" symbol="VN30F1M" context={FUTURES_CONTEXT} />,
      [],
    );
    setQtyAndPrice("1", "1.400,0");
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));
    await waitFor(() =>
      expect(screen.getByText("Giá phải nằm trong khoảng sàn 1.209,0 – trần 1.391,0.")).toBeTruthy(),
    );
  });

  it("a stock ticket on the derivatives account says the symbol does not trade there", () => {
    renderTrading(
      <OrderForm accountId={DERIV_ACCOUNT_ID} accountKind="derivatives" symbol="FPT" context={{ ...BASE_CONTEXT, info: STOCK_INFO }} />,
      [],
    );
    expect(screen.getByText("Mã này không giao dịch trên tài khoản phái sinh.")).toBeTruthy();
    expect((screen.getByRole("button", { name: SUBMIT_LABEL }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("OrderForm formatted quantity", () => {
  it("1.000 shares typed the vi-VN way are sent as 1000", async () => {
    const posted: unknown[] = [];
    renderTrading(<OrderForm accountId={ACCOUNT_ID} accountKind="base" symbol="FPT" context={BASE_CONTEXT} />, [
      route("POST", ORDERS_PATH, (options) => {
        posted.push(options?.body);
        return makeOrder({ quantity: 1000 });
      }),
    ]);
    setQtyAndPrice("1.000", "44.500");
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ quantity: 1000, limitPrice: 44_500 });
  });
});

describe("OrderForm idempotency key", () => {
  it("a 409 ORDER_IDEMPOTENCY_KEY_REUSED rotates the clientOrderId for the next attempt", async () => {
    const ids: string[] = [];
    renderTrading(<OrderForm accountId={ACCOUNT_ID} accountKind="base" symbol="FPT" context={BASE_CONTEXT} />, [
      route("POST", ORDERS_PATH, (options) => {
        ids.push((options?.body as { clientOrderId: string }).clientOrderId);
        return ids.length === 1 ? problem("ORDER_IDEMPOTENCY_KEY_REUSED") : makeOrder();
      }),
    ]);
    setQtyAndPrice("100", "44.500");
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));
    await waitFor(() => expect(ids).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));
    await waitFor(() => expect(ids).toHaveLength(EXPECTED_ATTEMPTS));
    expect(ids[1]).not.toBe(ids[0]);
  });
});

describe("OrderForm offline (BR-145)", () => {
  it("disables the submit with the Vietnamese hint while offline and re-enables it online", () => {
    renderTrading(<OrderForm accountId={ACCOUNT_ID} accountKind="base" symbol="FPT" context={BASE_CONTEXT} />, []);
    const submit = () => screen.getByRole("button", { name: SUBMIT_LABEL }) as HTMLButtonElement;
    expect(submit().disabled).toBe(false);

    act(() => setBrowserOnline(false));
    expect(submit().disabled).toBe(true);
    expect(screen.getByText("Mất kết nối — không thể đặt lệnh")).toBeTruthy();

    act(() => setBrowserOnline(true));
    expect(submit().disabled).toBe(false);
    expect(screen.queryByText("Mất kết nối — không thể đặt lệnh")).toBeNull();
  });
});

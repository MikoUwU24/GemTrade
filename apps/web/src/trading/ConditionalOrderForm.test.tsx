import type { OrderSide, TradingInfo } from "@gemtrade/contracts";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { problem, route } from "../auth/test-utils";
import { ConditionalOrderForm } from "./ConditionalOrderForm";
import { ACCOUNT_ID, renderTrading } from "./trading-test-utils";

const CONDITIONAL_PATH = `/accounts/${ACCOUNT_ID}/conditional-orders`;
const SUBMIT = "Đặt lệnh điều kiện";
const DEFAULT_QTY = 300;

const FPT_INFO: TradingInfo = {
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
  tickSizes: [
    { minPrice: 0, tick: 10 },
    { minPrice: 10_000, tick: 50 },
    { minPrice: 50_000, tick: 100 },
  ],
  limits: { ref: 44_900, ceil: 48_000, floor: 41_800 },
  fees: { tradeFeeBps: 15, sellTaxBps: 10 },
  futures: null,
};

const noop = () => undefined;

function renderForm(
  postHandler: (options?: { body?: unknown }) => unknown,
  options?: { readonly side?: OrderSide; readonly symbol?: string; readonly info?: TradingInfo; readonly defaultQuantity?: number },
) {
  const symbol = options?.symbol ?? "FPT";
  const side = options?.side ?? "sell";
  const info = options?.info ?? FPT_INFO;
  const defaultQuantity = options?.defaultQuantity ?? DEFAULT_QTY;
  return renderTrading(
    <ConditionalOrderForm accountId={ACCOUNT_ID} symbol={symbol} side={side} defaultQuantity={defaultQuantity} onDone={noop} />,
    [
      route("GET", `/instruments/${symbol}/trading-info`, () => info),
      route("POST", CONDITIONAL_PATH, postHandler),
    ],
  );
}

async function enableLeg(name: "Cắt lỗ" | "Chốt lời", trigger: string): Promise<void> {
  fireEvent.click(await screen.findByLabelText(name));
  fireEvent.change(screen.getByLabelText(`Giá kích hoạt ${name.toLowerCase()}`), { target: { value: trigger } });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ConditionalOrderForm (F-26)", () => {
  it("sends the typed vi-VN trigger 44.500 as 44500 with the position quantity by default", async () => {
    const posted: unknown[] = [];
    renderForm((options) => {
      posted.push(options?.body);
      return { conditionalOrders: [] };
    });
    await enableLeg("Cắt lỗ", "44.500");
    await waitFor(() => expect((screen.getByRole("button", { name: SUBMIT }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: SUBMIT }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ symbol: "FPT", quantity: 300, stopLoss: { triggerPrice: 44_500, orderType: "MKT" } });
  });

  it("shows the OCO order error in Vietnamese before any request when stop-loss ≥ take-profit", async () => {
    let calls = 0;
    renderForm(() => {
      calls += 1;
      return { conditionalOrders: [] };
    });
    await enableLeg("Cắt lỗ", "46.000");
    await enableLeg("Chốt lời", "45.000");
    await waitFor(() => expect((screen.getByRole("button", { name: SUBMIT }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: SUBMIT }));

    expect((await screen.findByRole("alert")).textContent).toContain("Giá cắt lỗ phải thấp hơn giá chốt lời.");
    expect(calls).toBe(0);
  });

  it("maps 422 CONDITIONAL_LIMIT_REACHED to the Vietnamese limit message", async () => {
    renderForm(() => problem("CONDITIONAL_LIMIT_REACHED"));
    await enableLeg("Chốt lời", "50.000");
    await waitFor(() => expect((screen.getByRole("button", { name: SUBMIT }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: SUBMIT }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Đã đạt tối đa 50 lệnh điều kiện đang chờ"),
    );
  });
});

describe("ConditionalOrderForm by side & futures (F-26, FRF6)", () => {
  it("shows 'Bán đóng vị thế' and sell button styling when side='sell'", () => {
    renderForm(() => ({ conditionalOrders: [] }), { side: "sell" });
    expect(screen.getByText("Bán đóng vị thế")).toBeTruthy();
    expect(screen.getByRole("button", { name: SUBMIT }).className).toContain("bg-sell");
  });

  it("shows 'Mua đóng vị thế' and accepts a buy-side OCO when side='buy'", async () => {
    const posted: unknown[] = [];
    const futuresInfo: TradingInfo = {
      ...FPT_INFO,
      symbol: "VN30F1M",
      contractSymbol: "41I1GC000",
      kind: "future",
      exchange: "HNX",
      priceScale: 1,
      lastTradingDate: "2030-01-17",
      lotSize: 1,
      tickSizes: [{ minPrice: 0, tick: 1 }],
      limits: { ref: 13_000, ceil: 13_910, floor: 12_090 },
      fees: null,
      futures: { vndPerPriceUnit: 10_000, initialMarginBps: 1_700, feePerContract: 20_000, taxBps: 5 },
    };
    renderForm(
      (options) => {
        posted.push(options?.body);
        return { conditionalOrders: [] };
      },
      { symbol: "VN30F1M", side: "buy", info: futuresInfo, defaultQuantity: 2 },
    );
    expect(screen.getByText("Mua đóng vị thế")).toBeTruthy();
    expect(screen.getByRole("button", { name: SUBMIT }).className).toContain("bg-buy");

    await enableLeg("Cắt lỗ", "1.320,0");
    await enableLeg("Chốt lời", "1.280,0");
    await waitFor(() => expect((screen.getByRole("button", { name: SUBMIT }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: SUBMIT }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      symbol: "VN30F1M",
      quantity: 2,
      stopLoss: { triggerPrice: 13_200, orderType: "MKT" },
      takeProfit: { triggerPrice: 12_800, orderType: "MKT" },
    });
  });
});

describe("ConditionalOrderForm OCO error by side (FRF6)", () => {
  it("maps 422 CONDITIONAL_OCO_ORDER to the buy-side message when side='buy'", async () => {
    const futuresInfo: TradingInfo = {
      ...FPT_INFO,
      symbol: "VN30F1M",
      contractSymbol: "41I1GC000",
      kind: "future",
      exchange: "HNX",
      priceScale: 1,
      lastTradingDate: "2030-01-17",
      lotSize: 1,
      tickSizes: [{ minPrice: 0, tick: 1 }],
      limits: { ref: 13_000, ceil: 13_910, floor: 12_090 },
      fees: null,
      futures: { vndPerPriceUnit: 10_000, initialMarginBps: 1_700, feePerContract: 20_000, taxBps: 5 },
    };
    renderForm(() => problem("CONDITIONAL_OCO_ORDER"), { symbol: "VN30F1M", side: "buy", info: futuresInfo, defaultQuantity: 2 });
    await enableLeg("Cắt lỗ", "1.320,0");
    await waitFor(() => expect((screen.getByRole("button", { name: SUBMIT }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: SUBMIT }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Giá cắt lỗ phải cao hơn giá chốt lời."),
    );
  });
});

describe("ConditionalOrderForm offline (BR-145)", () => {
  it("cannot be submitted while the browser is offline", async () => {
    renderForm(() => ({ conditionalOrders: [] }));
    await enableLeg("Cắt lỗ", "44.500");
    await waitFor(() => expect((screen.getByRole("button", { name: SUBMIT }) as HTMLButtonElement).disabled).toBe(false));

    act(() => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      window.dispatchEvent(new Event("offline"));
    });

    expect((screen.getByRole("button", { name: SUBMIT }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Mất kết nối — không thể đặt lệnh")).toBeTruthy();
  });
});

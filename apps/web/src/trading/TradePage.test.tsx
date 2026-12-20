import type { AccountDetail, AccountSummary, Order, TradingInfo } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { ApiProvider } from "../api/context";
import { createFakeClient, route, SAMPLE_ME } from "../auth/test-utils";
import { ToastProvider } from "../components/Toaster";
import { createMarketStore } from "../realtime/market-store";
import { RealtimeProvider } from "../realtime/RealtimeProvider";
import type { WsClient } from "../realtime/ws-client";
import { TradePage } from "./TradePage";
import { ACCOUNT_ID, makeOrder } from "./trading-test-utils";

const DERIV_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CLOSED_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const SAMPLE_CREATED_AT = "2030-01-01T00:00:00.000Z";

const BASE_SUMMARY: AccountSummary = {
  id: ACCOUNT_ID,
  kind: "base",
  purpose: "personal",
  seasonId: null,
  status: "active",
  periodNo: 2,
  initialCash: 1_000_000_000,
  createdAt: SAMPLE_CREATED_AT,
  closedAt: null,
  resetAvailableAt: null,
};

const CLOSED_SUMMARY: AccountSummary = {
  ...BASE_SUMMARY,
  id: CLOSED_ID,
  status: "closed",
  periodNo: 1,
  closedAt: SAMPLE_CREATED_AT,
};

const DERIV_SUMMARY: AccountSummary = {
  ...BASE_SUMMARY,
  id: DERIV_ID,
  kind: "derivatives",
  periodNo: 1,
  initialCash: 500_000_000,
};

const BASE_DETAIL: AccountDetail = {
  kind: "base",
  id: ACCOUNT_ID,
  status: "active",
  periodNo: 2,
  initialCash: 1_000_000_000,
  cash: { available: 1_000_000_000, held: 0 },
  positions: [],
};

const DERIV_DETAIL: AccountDetail = {
  kind: "derivatives",
  id: DERIV_ID,
  status: "active",
  periodNo: 1,
  initialCash: 500_000_000,
  cash: { balance: 500_000_000 },
  margin: { netAsset: 500_000_000, unrealizedPnl: 0, marginInUse: 0, marginAvailable: 500_000_000 },
  positions: [],
};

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
  tickSizes: [{ minPrice: 0, tick: 50 }],
  limits: { ref: 44_900, ceil: 48_000, floor: 41_800 },
  fees: { tradeFeeBps: 15, sellTaxBps: 10 },
  futures: null,
};

const VN30F_INFO = (symbol: string, contractSymbol: string): TradingInfo => ({
  ...FPT_INFO,
  symbol,
  contractSymbol,
  kind: "future",
  exchange: "HNX",
  priceScale: 1,
  lastTradingDate: "2030-01-17",
  lotSize: 1,
  tickSizes: [{ minPrice: 0, tick: 1 }],
  limits: { ref: 13_000, ceil: 13_910, floor: 12_090 },
  fees: null,
  futures: { vndPerPriceUnit: 10_000, initialMarginBps: 1_700, feePerContract: 20_000, taxBps: 5 },
});

function makeFakeWs(): { readonly client: WsClient; readonly emit: (event: string) => void } {
  const listeners = new Map<string, Set<() => void>>();
  const client = {
    subscribe: () => () => undefined,
    onEvent: (event: string, handler: () => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(handler);
      listeners.set(event, set);
      return () => set.delete(handler);
    },
    onReconnect: () => () => undefined,
    onTick: () => () => undefined,
    onState: () => () => undefined,
    reconnect: () => undefined,
    destroy: () => undefined,
  } as unknown as WsClient;
  return {
    client,
    emit: (event) => listeners.get(event)?.forEach((listener) => listener()),
  };
}

function renderTradePage(
  accounts: AccountSummary[] = [BASE_SUMMARY, DERIV_SUMMARY],
  extraRoutes: ReturnType<typeof route>[] = [],
  onBaseSymbolChange: (symbol: string) => void = () => undefined,
) {
  const ws = makeFakeWs();
  const store = createMarketStore();
  const fake = createFakeClient([
    ...extraRoutes,
    route("GET", "/auth/me", () => SAMPLE_ME),
    route("GET", "/accounts", () => ({ accounts })),
    route("GET", `/accounts/${ACCOUNT_ID}`, () => BASE_DETAIL),
    route("GET", `/accounts/${CLOSED_ID}`, () => ({ ...BASE_DETAIL, id: CLOSED_ID, status: "closed", periodNo: 1 })),
    route("GET", `/accounts/${DERIV_ID}`, () => DERIV_DETAIL),
    route("GET", `/accounts/${ACCOUNT_ID}/orders`, () => ({ orders: [] })),
    route("GET", `/accounts/${CLOSED_ID}/orders`, () => ({ orders: [makeOrder({ accountId: CLOSED_ID })] })),
    route("GET", `/accounts/${DERIV_ID}/orders`, () => ({ orders: [] })),
    route("GET", "/instruments/FPT/trading-info", () => FPT_INFO),
    route("GET", "/instruments/VN30F1M/trading-info", () => VN30F_INFO("VN30F1M", "41I1GC000")),
    route("GET", "/instruments/VN30F2M/trading-info", () => VN30F_INFO("VN30F2M", "41I1GD000")),
  ]);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (symbol: string) => (
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider client={ws.client} store={store}>
          <ToastProvider>
            <TradePage initialSymbol={symbol} onBaseSymbolChange={onBaseSymbolChange} />
          </ToastProvider>
        </RealtimeProvider>
      </QueryClientProvider>
    </ApiProvider>
  );
  const view = render(wrap("FPT"));
  return {
    ...fake,
    ws,
    store,
    queryClient,
    rerenderSymbol: (symbol: string) => view.rerender(wrap(symbol)),
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const MIN_REFETCH_CALLS = 2;

describe("TradePage", () => {
  it("an order_changed event refetches the order book", async () => {
    let ordersCalls = 0;
    const { ws } = renderTradePage([BASE_SUMMARY], [
      route("GET", `/accounts/${ACCOUNT_ID}/orders`, () => {
        ordersCalls += 1;
        return { orders: [] as Order[] };
      }),
    ]);

    await waitFor(() => expect(ordersCalls).toBe(1));
    ws.emit("order_changed");
    await waitFor(() => expect(ordersCalls).toBeGreaterThanOrEqual(MIN_REFETCH_CALLS));
  });

  it("a closed period is read-only: its open order row shows without a cancel button", async () => {
    renderTradePage([BASE_SUMMARY, CLOSED_SUMMARY]);
    await waitFor(() => expect(screen.getByText("Đặt lệnh")).toBeTruthy());

    fireEvent.change(screen.getByLabelText("Giai đoạn"), { target: { value: CLOSED_ID } });
    expect(await screen.findByRole("cell", { name: "FPT" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Đặt lệnh" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hủy" })).toBeNull();
    expect(screen.getByText("Giai đoạn đã đóng — chỉ xem.")).toBeTruthy();
  });

  it("periods are labelled with the pinned copy", async () => {
    renderTradePage([BASE_SUMMARY, CLOSED_SUMMARY]);
    expect(await screen.findByRole("option", { name: "Giai đoạn 2 (đang dùng)" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Giai đoạn 1" })).toBeTruthy();
  });
});

const COMP_RUNNING_ACCOUNT_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const COMP_RUNNING_SEASON_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const COMP_UPCOMING_ACCOUNT_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01";
const COMP_FROZEN_ACCOUNT_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee02";
const COMP_UPCOMING_SEASON_ID = "ffffffff-ffff-4fff-8fff-ffffffffff01";
const COMP_FROZEN_SEASON_ID = "ffffffff-ffff-4fff-8fff-ffffffffff02";

function makeCompetitionSummary(
  id: string,
  seasonId: string,
  status: AccountSummary["status"] = "active",
): AccountSummary {
  return { ...BASE_SUMMARY, id, purpose: "competition", seasonId, status, periodNo: 1 };
}

function makeSeasonEntry(input: {
  readonly seasonId: string;
  readonly accountId: string;
  readonly name: string;
  readonly seasonStatus: "upcoming" | "running";
  readonly status?: "active" | "disqualified";
}) {
  return {
    seasonId: input.seasonId,
    accountId: input.accountId,
    status: input.status ?? "active",
    disqualifiedReason: input.status === "disqualified" ? "Vi phạm" : null,
    createdAt: SAMPLE_CREATED_AT,
    name: input.name,
    market: "vn",
    startsOn: "2030-01-01",
    endsOn: "2030-01-31",
    accountKind: "base" as const,
    seasonStatus: input.seasonStatus,
  };
}

describe("TradePage competition accounts (D2)", () => {
  it("selects a competition account and fetches its detail and orders", async () => {
    const compSummary = makeCompetitionSummary(COMP_RUNNING_ACCOUNT_ID, COMP_RUNNING_SEASON_ID);
    let compDetailCalls = 0;
    let compOrderCalls = 0;
    renderTradePage([BASE_SUMMARY, compSummary], [
      route("GET", "/me/seasons", () => ({
        entries: [
          makeSeasonEntry({
            seasonId: COMP_RUNNING_SEASON_ID,
            accountId: COMP_RUNNING_ACCOUNT_ID,
            name: "Giải Mùa Xuân",
            seasonStatus: "running",
          }),
        ],
      })),
      route("GET", `/accounts/${COMP_RUNNING_ACCOUNT_ID}`, () => {
        compDetailCalls += 1;
        return { ...BASE_DETAIL, id: COMP_RUNNING_ACCOUNT_ID };
      }),
      route("GET", `/accounts/${COMP_RUNNING_ACCOUNT_ID}/orders`, () => {
        compOrderCalls += 1;
        return { orders: [] };
      }),
    ]);

    expect(await screen.findByRole("option", { name: "Thi đấu: Giải Mùa Xuân" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Giai đoạn"), { target: { value: COMP_RUNNING_ACCOUNT_ID } });

    await waitFor(() => {
      expect(compDetailCalls).toBeGreaterThanOrEqual(1);
      expect(compOrderCalls).toBeGreaterThanOrEqual(1);
    });
  });
});

describe("TradePage competition status guards (D5)", () => {
  it("labels frozen competition accounts distinctly and blocks order placement while season is upcoming", async () => {
    const upcomingSummary = makeCompetitionSummary(COMP_UPCOMING_ACCOUNT_ID, COMP_UPCOMING_SEASON_ID);
    const frozenSummary = makeCompetitionSummary(COMP_FROZEN_ACCOUNT_ID, COMP_FROZEN_SEASON_ID, "frozen");
    renderTradePage([BASE_SUMMARY, upcomingSummary, frozenSummary], [
      route("GET", "/me/seasons", () => ({
        entries: [
          makeSeasonEntry({
            seasonId: COMP_UPCOMING_SEASON_ID,
            accountId: COMP_UPCOMING_ACCOUNT_ID,
            name: "Giải Sắp Tới",
            seasonStatus: "upcoming",
          }),
          makeSeasonEntry({
            seasonId: COMP_FROZEN_SEASON_ID,
            accountId: COMP_FROZEN_ACCOUNT_ID,
            name: "Giải Bị Loại",
            seasonStatus: "running",
            status: "disqualified",
          }),
        ],
      })),
      route("GET", `/accounts/${COMP_UPCOMING_ACCOUNT_ID}`, () => ({ ...BASE_DETAIL, id: COMP_UPCOMING_ACCOUNT_ID })),
      route("GET", `/accounts/${COMP_UPCOMING_ACCOUNT_ID}/orders`, () => ({ orders: [] })),
      route("GET", `/accounts/${COMP_FROZEN_ACCOUNT_ID}`, () => ({ ...BASE_DETAIL, id: COMP_FROZEN_ACCOUNT_ID })),
      route("GET", `/accounts/${COMP_FROZEN_ACCOUNT_ID}/orders`, () => ({ orders: [] })),
    ]);

    expect(await screen.findByRole("option", { name: "Thi đấu: Giải Bị Loại (đã đóng băng)" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Giai đoạn"), { target: { value: COMP_UPCOMING_ACCOUNT_ID } });
    expect(await screen.findByText("Mùa giải chưa bắt đầu — chưa thể đặt lệnh.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Đặt lệnh" })).toBeNull();
  });
});

describe("TradePage derivatives (Ruling 16)", () => {
  it("Phái sinh loads the derivatives order book, defaults to VN30F1M and shows the quick pick, not the portfolio, reset or periods", async () => {
    let derivativesOrderCalls = 0;
    renderTradePage([BASE_SUMMARY, DERIV_SUMMARY], [
      route("GET", `/accounts/${DERIV_ID}/orders`, () => {
        derivativesOrderCalls += 1;
        return { orders: [] as Order[] };
      }),
    ]);
    await screen.findByText("Danh mục");

    fireEvent.click(screen.getByRole("button", { name: "Phái sinh" }));

    expect(await screen.findByText("Hợp đồng: VN30F1M → 41I1GC000")).toBeTruthy();
    expect(screen.getByRole("button", { name: "VN30F2M" })).toBeTruthy();
    expect(await screen.findByText("Danh mục phái sinh")).toBeTruthy();
    expect(screen.getByText("Chưa có vị thế")).toBeTruthy();
    expect(derivativesOrderCalls).toBeGreaterThan(0);
    expect(screen.queryByText("Danh mục")).toBeNull();
    expect(screen.queryByRole("button", { name: "Đặt lại tài khoản" })).toBeNull();
    expect(screen.queryByLabelText("Giai đoạn")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "VN30F2M" }));
    expect(await screen.findByText("Hợp đồng: VN30F2M → 41I1GD000")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cơ sở" }));
    expect(await screen.findByText("Danh mục")).toBeTruthy();
    expect((screen.getByLabelText("Mã CK") as HTMLInputElement).value).toBe("FPT");
  });
});

describe("TradePage conditional orders (F-26, FR1)", () => {
  it("shows the Lệnh điều kiện tab on both base and derivatives accounts", async () => {
    renderTradePage([BASE_SUMMARY, DERIV_SUMMARY], [
      route("GET", `/accounts/${ACCOUNT_ID}/conditional-orders`, () => ({ conditionalOrders: [] })),
      route("GET", `/accounts/${DERIV_ID}/conditional-orders`, () => ({ conditionalOrders: [] })),
    ]);
    expect(await screen.findByRole("tab", { name: "Lệnh điều kiện" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Phái sinh" }));
    expect(await screen.findByText("Danh mục phái sinh")).toBeTruthy();
    const derivTab = screen.getByRole("tab", { name: "Lệnh điều kiện" });
    expect(derivTab).toBeTruthy();
    fireEvent.mouseDown(derivTab, { button: 0 });
    expect(await screen.findByText("Chưa có lệnh điều kiện.")).toBeTruthy();
    // FR1 supersedes R2: attached exits are available on derivatives tickets too.
    expect(screen.getByRole("button", { name: "Cắt lỗ / Chốt lời kèm theo" })).toBeTruthy();
  });

  it("refetches the conditional list on a notification event (triggered or rejected)", async () => {
    let listCalls = 0;
    const { ws } = renderTradePage([BASE_SUMMARY, DERIV_SUMMARY], [
      route("GET", `/accounts/${ACCOUNT_ID}/conditional-orders`, () => {
        listCalls += 1;
        return { conditionalOrders: [] };
      }),
    ]);
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Lệnh điều kiện" }), { button: 0 });
    expect(await screen.findByText("Chưa có lệnh điều kiện.")).toBeTruthy();
    const before = listCalls;

    ws.emit("notification");

    await waitFor(() => expect(listCalls).toBeGreaterThan(before));
  });
});

describe("TradePage reset (BR-31)", () => {
  it("reset is disabled until resetAvailableAt, shown as dd/MM/yyyy HH:mm in Vietnam time", async () => {
    renderTradePage([{ ...BASE_SUMMARY, resetAvailableAt: "2099-01-01T00:00:00.000Z" }]);
    const disabledButton = await screen.findByRole("button", { name: "Đặt lại tài khoản" });
    expect((disabledButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Có thể đặt lại từ 01/01/2099 07:00")).toBeTruthy();
  });

  it("confirming resets the account and announces the new period", async () => {
    const resets: string[] = [];
    renderTradePage([BASE_SUMMARY], [
      route("POST", `/accounts/${ACCOUNT_ID}/reset`, () => {
        resets.push(ACCOUNT_ID);
        return { account: { ...BASE_SUMMARY, id: CLOSED_ID, periodNo: 3 } };
      }),
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "Đặt lại tài khoản" }));
    expect(
      screen.getByText("Tài khoản sẽ về 1.000.000.000 đ, lệnh đang chờ bị hủy. Lịch sử giai đoạn cũ vẫn xem được."),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Đặt lại" }));

    expect(await screen.findByText("Đã đặt lại tài khoản. Bắt đầu giai đoạn 3.")).toBeTruthy();
    expect(resets).toEqual([ACCOUNT_ID]);
  });
});

describe("TradePage review minors", () => {
  it("toggle buttons expose aria-pressed (review M-8)", async () => {
    renderTradePage([BASE_SUMMARY, DERIV_SUMMARY]);
    const baseToggle = await screen.findByRole("button", { name: "Cơ sở" });
    const derivToggle = screen.getByRole("button", { name: "Phái sinh" });
    expect(baseToggle.getAttribute("aria-pressed")).toBe("true");
    expect(derivToggle.getAttribute("aria-pressed")).toBe("false");
    expect((await screen.findByRole("button", { name: "Mua" })).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Bán" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("unknown symbol shows an error message instead of loading forever (review M-12)", async () => {
    renderTradePage([BASE_SUMMARY], [
      route("GET", "/instruments/MISSING/trading-info", () => {
        throw new Error("NOT_FOUND");
      }),
    ]);
    const input = await screen.findByLabelText("Mã CK");
    fireEvent.change(input, { target: { value: "MISSING" } });
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("a 429 from another tab shows the cooldown message and closes the dialog without an unhandled rejection", async () => {
    renderTradePage([BASE_SUMMARY], [
      route("POST", `/accounts/${ACCOUNT_ID}/reset`, () => new ApiError({ status: 429, code: "ACCOUNT_RESET_TOO_SOON" })),
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "Đặt lại tài khoản" }));
    fireEvent.click(screen.getByRole("button", { name: "Đặt lại" }));

    expect(await screen.findByText("Tài khoản chỉ được đặt lại 1 lần trong 7 ngày.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Đặt lại" })).toBeNull());
  });

  it("syncs base symbol when initialSymbol prop changes (review M-13)", async () => {
    const { rerenderSymbol } = renderTradePage([BASE_SUMMARY], [
      route("GET", "/instruments/VNM/trading-info", () => ({ ...FPT_INFO, symbol: "VNM" })),
    ]);
    const input = (await screen.findByLabelText("Mã CK")) as HTMLInputElement;
    expect(input.value).toBe("FPT");
    rerenderSymbol("VNM");
    await waitFor(() => expect(input.value).toBe("VNM"));
  });
});

describe("TradePage session phase (cleanup I2)", () => {
  it("a tab opened during the lunch break accepts an order once CONT arrives, without a refocus", async () => {
    let phase: TradingInfo["phase"] = "BREAK";
    let posted = 0;
    let infoCalls = 0;
    const { store, queryClient } = renderTradePage([BASE_SUMMARY], [
      route("GET", "/instruments/FPT/trading-info", () => {
        infoCalls += 1;
        return { ...FPT_INFO, phase };
      }),
      route("POST", `/accounts/${ACCOUNT_ID}/orders`, () => {
        posted += 1;
        return makeOrder();
      }),
    ]);
    store.applySession({ phase: "BREAK" });
    fireEvent.change(await screen.findByLabelText("Khối lượng"), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText("Giá"), { target: { value: "44.500" } });
    fireEvent.click(screen.getByRole("button", { name: "Đặt lệnh" }));
    expect(await screen.findByText("Thị trường hiện đang đóng cửa.")).toBeTruthy();
    expect(posted).toBe(0);

    phase = "CONT";
    store.applySession({ phase: "CONT" });
    await waitFor(() => expect(infoCalls).toBeGreaterThanOrEqual(MIN_REFETCH_CALLS));
    await waitFor(() =>
      expect(queryClient.getQueryData<TradingInfo>(["trading", "info", "FPT"])?.phase).toBe("CONT"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Đặt lệnh" }));
    await waitFor(() => expect(posted).toBe(1));
    expect(screen.queryByText("Thị trường hiện đang đóng cửa.")).toBeNull();
  });
});

describe("TradePage symbol picker (review M-12)", () => {
  async function submitSymbol(nextSymbol: string): Promise<void> {
    const input = await screen.findByLabelText("Mã CK");
    fireEvent.change(input, { target: { value: nextSymbol } });
    fireEvent.submit(input.closest("form")!);
  }

  it("an unknown symbol (404) says the symbol was not found", async () => {
    renderTradePage([BASE_SUMMARY], [
      route("GET", "/instruments/MISSING/trading-info", () => new ApiError({ status: 404, code: "INSTRUMENT_NOT_FOUND" })),
    ]);
    await submitSymbol("MISSING");
    expect((await screen.findByRole("alert")).textContent).toBe("Không tìm thấy thông tin giao dịch cho mã MISSING.");
  });

  it("a server or network error is not reported as an unknown symbol", async () => {
    renderTradePage([BASE_SUMMARY], [
      route("GET", "/instruments/VNM/trading-info", () => new ApiError({ status: 500, code: "INTERNAL" })),
    ]);
    await submitSymbol("VNM");
    expect((await screen.findByRole("alert")).textContent).toBe("Đã có lỗi xảy ra, vui lòng thử lại.");
  });

  it("a base symbol change is written back for the ?symbol= search param", async () => {
    const written: string[] = [];
    renderTradePage(
      [BASE_SUMMARY],
      [route("GET", "/instruments/VNM/trading-info", () => ({ ...FPT_INFO, symbol: "VNM" }))],
      (symbol) => written.push(symbol),
    );
    await submitSymbol("VNM");
    await waitFor(() => expect(written).toEqual(["VNM"]));
  });
});

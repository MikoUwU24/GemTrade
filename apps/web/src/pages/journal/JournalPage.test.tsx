import type { AccountSummary, JournalResponse, RoundTrip } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { problem, renderApp, route, SAMPLE_ME } from "../../auth/test-utils";

const ACCOUNT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OLD_ACCOUNT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ORDER_A = "11111111-1111-4111-8111-111111111111";
const ORDER_B = "22222222-2222-4222-8222-222222222222";
const ORDER_C = "33333333-3333-4333-8333-333333333333";

const BASE: AccountSummary = {
  id: ACCOUNT_ID, userId: SAMPLE_ME.id, kind: "base", purpose: "personal", seasonId: null, status: "active", periodNo: 2,
  initialCash: 1_000_000_000, createdAt: "2030-01-01T00:00:00.000Z", closedAt: null, resetAvailableAt: null,
} as AccountSummary;
const OLD: AccountSummary = { ...BASE, id: OLD_ACCOUNT_ID, status: "closed", periodNo: 1, closedAt: "2030-01-02T00:00:00.000Z" };

const ENTRY_VALUE = 2_500_000;
const FPT_PNL = 120_000;
const VNM_PNL = -50_000;
const HPG_PNL = 30_000;

function trip(input: { readonly symbol: string; readonly pnl: number; readonly orderId: string; readonly closedAt: string }): RoundTrip {
  const { symbol, pnl, orderId, closedAt } = input;
  return {
    symbol, openedAt: "2030-01-07T02:00:00.000Z", closedAt, quantity: 100, entryValue: ENTRY_VALUE, exitValue: ENTRY_VALUE + pnl,
    fees: 0, taxes: 0, pnl, holdingSessions: 2, orderIds: [orderId], tags: [],
  };
}

const TRIPS = [
  trip({ symbol: "FPT", pnl: FPT_PNL, orderId: ORDER_A, closedAt: "2030-01-09T02:00:00.000Z" }),
  trip({ symbol: "VNM", pnl: VNM_PNL, orderId: ORDER_B, closedAt: "2030-01-10T02:00:00.000Z" }),
  trip({ symbol: "HPG", pnl: HPG_PNL, orderId: ORDER_C, closedAt: "2030-01-11T02:00:00.000Z" }),
];

const TWO_WINS = 2;

const JOURNAL: JournalResponse = {
  accountId: ACCOUNT_ID, trips: TRIPS, openTrips: [], notes: [], exportsLeftToday: 9,
  summary: {
    tradeCount: TRIPS.length, winRate: TWO_WINS / TRIPS.length, averagePnl: (FPT_PNL + VNM_PNL + HPG_PNL) / TRIPS.length, best: TRIPS[0]!, worst: TRIPS[1]!, averageHoldingSessions: 2,
    pnlBySymbol: { FPT: FPT_PNL, VNM: VNM_PNL, HPG: HPG_PNL }, pnlByTag: {},
  },
};
const EMPTY: JournalResponse = {
  ...JOURNAL, accountId: OLD_ACCOUNT_ID, trips: [], exportsLeftToday: 10,
  summary: { tradeCount: 0, winRate: null, averagePnl: null, best: null, worst: null, averageHoldingSessions: null, pnlBySymbol: {}, pnlByTag: {} },
};

function renderJournal(extra: ReturnType<typeof route>[] = []) {
  return renderApp("/journal", [
    ...extra,
    route("GET", "/auth/me", () => SAMPLE_ME),
    route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
    route("GET", "/accounts", () => ({ accounts: [BASE, OLD] })),
    route("GET", `/accounts/${ACCOUNT_ID}/journal`, () => JOURNAL),
    route("GET", `/accounts/${OLD_ACCOUNT_ID}/journal`, () => EMPTY),
  ]);
}

function cardValue(label: string): string {
  const term = screen.getByText(label, { selector: "dt" });
  return term.nextElementSibling?.textContent ?? "";
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("JournalPage (/journal)", () => {
  it("shows vi-VN summary cards and switches period to an empty one", async () => {
    renderJournal();
    expect(await screen.findByText("Tỷ lệ thắng", { selector: "dt" })).toBeTruthy();
    expect(cardValue("Tỷ lệ thắng")).toBe("66,7%");
    expect(screen.getByText("Còn 9 lượt hôm nay")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Giai đoạn"), { target: { value: OLD_ACCOUNT_ID } });
    await waitFor(() => expect(cardValue("Tỷ lệ thắng")).toBe("—"));
    expect(screen.getByText("Chưa có giao dịch khép kín trong giai đoạn này.")).toBeTruthy();
  });

  it("sorts trips by pnl when the header is clicked", async () => {
    renderJournal();
    await screen.findAllByTestId("journal-trip");
    fireEvent.click(screen.getByRole("button", { name: /^Lãi\/lỗ/ }));
    const symbols = screen.getAllByTestId("journal-trip").map((row) => within(row).getAllByRole("link")[0]!.textContent);
    expect(symbols).toEqual(["FPT", "HPG", "VNM"]);
    fireEvent.click(screen.getByRole("button", { name: /^Lãi\/lỗ/ }));
    expect(screen.getAllByTestId("journal-trip").map((row) => within(row).getAllByRole("link")[0]!.textContent)).toEqual(["VNM", "HPG", "FPT"]);
  });

  it("saves a note for the trip's opening order", async () => {
    const saved = vi.fn(() => ({ orderId: ORDER_A, reason: "breakout", exitPlan: "", tag: "swing", updatedAt: "2030-01-12T00:00:00.000Z" }));
    const { send } = renderJournal([route("PUT", `/accounts/${ACCOUNT_ID}/orders/${ORDER_A}/note`, saved)]);
    const fptRow = (await screen.findAllByTestId("journal-trip")).find((row) => row.textContent?.includes("FPT"))!;
    fireEvent.click(within(fptRow).getByRole("button", { name: "Ghi chú" }));
    const form = screen.getByRole("form", { name: "Ghi chú lệnh" });
    fireEvent.change(within(form).getByLabelText(/Lý do vào lệnh/), { target: { value: "breakout" } });
    fireEvent.change(within(form).getByLabelText("Nhãn"), { target: { value: " swing " } });
    fireEvent.click(within(form).getByRole("button", { name: "Lưu" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("PUT", `/accounts/${ACCOUNT_ID}/orders/${ORDER_A}/note`, {
      body: { reason: "breakout", exitPlan: "", tag: "swing" },
    }));
  });

  it("shows the Vietnamese message when the daily export limit is reached", async () => {
    renderJournal([route("GET", `/accounts/${ACCOUNT_ID}/exports/orders.csv`, () => problem("EXPORT_DAILY_LIMIT"))]);
    fireEvent.click(await screen.findByRole("button", { name: "Xuất lệnh" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Bạn đã dùng hết 10 lượt xuất CSV hôm nay.");
  });
});

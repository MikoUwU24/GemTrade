import type { FxOrder } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { route } from "../../auth/test-utils";
import { formatMoney } from "../../format/money";
import { renderTrading } from "../trading-test-utils";
import { FxOrdersList } from "./FxOrdersList";

const ACCOUNT_ID = "22222222-2222-4222-8222-222222222222";
const PENDING_ID = "11111111-1111-4111-8111-111111111111";
const FILLED_ID = "33333333-3333-4333-8333-333333333333";
const HTTP_CONFLICT = 409;
const PENDING_AMOUNT_USD = 100_000;
const FILLED_AMOUNT_EUR = 45_409;

const PENDING_ORDER: FxOrder = {
  id: PENDING_ID,
  accountId: ACCOUNT_ID,
  clientOrderId: "fx-pending",
  from: "USD",
  to: "EUR",
  amount: 100_000,
  amountTo: null,
  rate: null,
  status: "pending",
  placedAt: "2030-05-06T14:11:00.000Z",
  filledAt: null,
};

const FILLED_ORDER: FxOrder = {
  id: FILLED_ID,
  accountId: ACCOUNT_ID,
  clientOrderId: "fx-filled",
  from: "USD",
  to: "EUR",
  amount: 50_000,
  amountTo: 45_409,
  rate: "0.90818181",
  status: "filled",
  placedAt: "2030-05-06T14:00:00.000Z",
  filledAt: "2030-05-06T14:15:00.000Z",
};

afterEach(cleanup);

describe("FxOrdersList", () => {
  it("lists FX orders with Vietnamese statuses and cancels pending order via DELETE /trading/fx-orders/:id", async () => {
    let deletedId: string | undefined;
    renderTrading(<FxOrdersList orders={[PENDING_ORDER, FILLED_ORDER]} />, [
      route("DELETE", `/trading/fx-orders/${PENDING_ID}`, () => {
        deletedId = PENDING_ID;
        return { ...PENDING_ORDER, status: "cancelled" };
      }),
    ]);

    expect(screen.getByText("Đang chờ")).toBeTruthy();
    expect(screen.getByText("Đã khớp")).toBeTruthy();
    expect(screen.getByText(formatMoney(PENDING_AMOUNT_USD, "USD").replaceAll("\u00a0", " "))).toBeTruthy();
    expect(screen.getByText(formatMoney(FILLED_AMOUNT_EUR, "EUR").replaceAll("\u00a0", " "))).toBeTruthy();

    const cancelButtons = screen.getAllByRole("button", { name: "Hủy" });
    expect(cancelButtons).toHaveLength(1);
    fireEvent.click(cancelButtons[0]!);

    await waitFor(() => expect(deletedId).toBe(PENDING_ID));
  });

  it("shows 409 FX_ORDER_NOT_PENDING message in role=alert when cancel fails", async () => {
    renderTrading(<FxOrdersList orders={[PENDING_ORDER]} />, [
      route("DELETE", `/trading/fx-orders/${PENDING_ID}`, () => {
        return new ApiError({ status: HTTP_CONFLICT, code: "FX_ORDER_NOT_PENDING" });
      }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Hủy" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Lệnh đổi tiền không còn ở trạng thái chờ xử lý.");
  });
});

describe("FxOrdersList — execution rate format (D6)", () => {
  it("shows the stored 8-decimal rate with vi-VN decimals, 4 places, like the indicative rate", () => {
    const jpyOrder: FxOrder = { ...FILLED_ORDER, id: PENDING_ID, to: "JPY", amountTo: 7_492_500, rate: "149.85000000" };
    renderTrading(<FxOrdersList orders={[FILLED_ORDER, jpyOrder]} canCancel={false} />, []);

    expect(screen.getByText("0,9081")).toBeTruthy();
    expect(screen.getByText("149,8500")).toBeTruthy();
    expect(screen.queryByText("0.90818181")).toBeNull();
  });
});

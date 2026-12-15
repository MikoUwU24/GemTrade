import type { ConditionalOrder } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { route } from "../auth/test-utils";
import { ConditionalOrdersPanel } from "./ConditionalOrdersPanel";
import { ACCOUNT_ID, makeOrder, renderTrading } from "./trading-test-utils";

const CONDITIONAL_PATH = `/accounts/${ACCOUNT_ID}/conditional-orders`;
const ROWS_WITH_LIMIT = 2;
const ROW_COUNT = 3;
const PARENT_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function conditional(overrides: Partial<ConditionalOrder>): ConditionalOrder {
  return {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
    accountId: ACCOUNT_ID,
    symbol: "FPT",
    side: "sell",
    kind: "stop_loss",
    triggerPrice: 44_000,
    orderType: "LO",
    limitPrice: 43_900,
    quantity: 1_000,
    ocoGroupId: null,
    parentOrderId: null,
    status: "active",
    rejectCode: null,
    rejectDetail: null,
    cancelReason: null,
    triggeredOrderId: null,
    createdAt: "2030-01-07T03:00:00.000Z",
    expiresOn: "2030-02-25",
    ...overrides,
  };
}

afterEach(cleanup);

describe("ConditionalOrdersPanel (F-26)", () => {
  it("lists rows with vi-VN prices, Vietnamese statuses and a dd/MM/yyyy expiry", async () => {
    renderTrading(
      <ConditionalOrdersPanel accountId={ACCOUNT_ID} orders={[makeOrder({ id: PARENT_ID, filledQuantity: 0 })]} canCancel />,
      [
        route("GET", CONDITIONAL_PATH, () => ({
          conditionalOrders: [
            conditional({}),
            conditional({ id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2", kind: "take_profit", orderType: "MKT", limitPrice: null, parentOrderId: PARENT_ID }),
            conditional({ id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3", status: "rejected", rejectCode: "ORDER_PRICE_OUT_OF_BAND" }),
          ],
        })),
      ],
    );

    expect(await screen.findAllByText("LO giá 43.900")).toHaveLength(ROWS_WITH_LIMIT);
    expect(screen.getByText("MP")).toBeTruthy();
    expect(screen.getAllByText("44.000")).toHaveLength(ROW_COUNT);
    expect(screen.getByText("Đang chờ")).toBeTruthy();
    expect(screen.getByText("Chờ lệnh mua khớp")).toBeTruthy();
    expect(screen.getByText(/^Bị từ chối: /u)).toBeTruthy();
    expect(screen.getAllByText("25/02/2030")).toHaveLength(ROW_COUNT);
  });

  it("cancels only after the confirmation", async () => {
    let deleted = 0;
    renderTrading(<ConditionalOrdersPanel accountId={ACCOUNT_ID} orders={[]} canCancel />, [
      route("GET", CONDITIONAL_PATH, () => ({ conditionalOrders: [conditional({})] })),
      route("DELETE", `${CONDITIONAL_PATH}/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1`, () => {
        deleted += 1;
        return conditional({ status: "cancelled", cancelReason: "user" });
      }),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "Hủy" }));
    expect(deleted).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận hủy" }));
    await waitFor(() => expect(deleted).toBe(1));
  });
});

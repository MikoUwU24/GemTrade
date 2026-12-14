import type { FxRatesResponse, WalletBalance } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import { route } from "../../auth/test-utils";
import { renderTrading } from "../trading-test-utils";
import { FxDialog } from "./FxDialog";

const WALLETS: readonly WalletBalance[] = [
  { currency: "USD", available: 10_000_000, held: 0 },
  { currency: "EUR", available: 0, held: 0 },
  { currency: "GBP", available: 0, held: 0 },
  { currency: "JPY", available: 0, held: 0 },
];

const FX_RATES: FxRatesResponse = {
  rates: {
    EURUSD: "1.10000000",
    GBPUSD: "1.25000000",
    USDJPY: "150.00000000",
  },
  asOf: "2030-05-06T14:10:00.000Z",
};

const HTTP_UNPROCESSABLE = 422;
const HTTP_CONFLICT = 409;
const EXPECTED_FX_AMOUNT = 100_000;
const NEXT_RATE_COPY = "Thực hiện ở lần cập nhật tỷ giá kế tiếp";

function makeFxOrder(amount: number) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    accountId: "22222222-2222-4222-8222-222222222222",
    clientOrderId: "fx-1",
    from: "USD",
    to: "EUR",
    amount,
    amountTo: null,
    rate: null,
    status: "pending",
    placedAt: "2030-05-06T14:11:00.000Z",
    filledAt: null,
  };
}

afterEach(cleanup);

describe("FxDialog — submit", () => {
  it("shows indicative rate + next-cycle notice and submits USD->EUR 1.000,00 as amount 100000", async () => {
    let submittedBody: unknown;
    const onOpenChange = vi.fn();
    renderTrading(<FxDialog open onOpenChange={onOpenChange} wallets={WALLETS} />, [
      route("GET", "/trading/fx-rates", () => FX_RATES),
      route("POST", "/trading/fx-orders", (options) => {
        submittedBody = options?.body;
        return makeFxOrder(EXPECTED_FX_AMOUNT);
      }),
    ]);

    expect(screen.getByText(NEXT_RATE_COPY)).toBeTruthy();
    expect(await screen.findByText(/1 USD ≈/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Từ ví"), { target: { value: "USD" } });
    fireEvent.change(screen.getByLabelText("Sang ví"), { target: { value: "EUR" } });
    fireEvent.change(screen.getByLabelText("Số tiền"), { target: { value: "1.000,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận đổi tiền" }));

    await waitFor(() =>
      expect(submittedBody).toMatchObject({ from: "USD", to: "EUR", amount: EXPECTED_FX_AMOUNT }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("FxDialog — error states", () => {
  it("displays Vietnamese error in role=alert on 422 response", async () => {
    renderTrading(<FxDialog open onOpenChange={vi.fn()} wallets={WALLETS} />, [
      route("GET", "/trading/fx-rates", () => FX_RATES),
      route("POST", "/trading/fx-orders", () => new ApiError({ status: HTTP_UNPROCESSABLE, code: "FX_CASH_INSUFFICIENT" })),
    ]);

    await screen.findByText(NEXT_RATE_COPY);
    fireEvent.change(screen.getByLabelText("Số tiền"), { target: { value: "100,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận đổi tiền" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Số dư ví ngoại tệ khả dụng không đủ.");
  });

  it("displays Vietnamese conflict message in role=alert on 409 ACCOUNT_STATUS_INACTIVE", async () => {
    renderTrading(<FxDialog open onOpenChange={vi.fn()} wallets={WALLETS} />, [
      route("GET", "/trading/fx-rates", () => FX_RATES),
      route("POST", "/trading/fx-orders", () => new ApiError({ status: HTTP_CONFLICT, code: "ACCOUNT_STATUS_INACTIVE" })),
    ]);

    await screen.findByText(NEXT_RATE_COPY);
    fireEvent.change(screen.getByLabelText("Số tiền"), { target: { value: "100,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận đổi tiền" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Tài khoản giao dịch không ở trạng thái hoạt động.");
  });
});

describe("FxDialog — huge amounts (D3)", () => {
  it("an amount whose converted value passes a safe integer does not crash the dialog", async () => {
    renderTrading(<FxDialog open onOpenChange={vi.fn()} wallets={WALLETS} />, [
      route("GET", "/trading/fx-rates", () => FX_RATES),
    ]);

    expect(await screen.findByText(/1 USD ≈/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Từ ví"), { target: { value: "USD" } });
    fireEvent.change(screen.getByLabelText("Sang ví"), { target: { value: "JPY" } });
    fireEvent.change(screen.getByLabelText("Số tiền"), { target: { value: "90.000.000.000.000,00" } });

    expect(screen.getByRole("button", { name: "Xác nhận đổi tiền" })).toBeTruthy();
  });
});

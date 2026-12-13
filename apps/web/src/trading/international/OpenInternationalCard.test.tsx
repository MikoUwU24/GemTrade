import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import { route } from "../../auth/test-utils";
import { renderTrading } from "../trading-test-utils";
import { OpenInternationalCard } from "./OpenInternationalCard";

const INTL_ID = "11111111-2222-4333-8444-555555555555";
const INITIAL_CASH_USD_CENTS = 10_000_000;
const HTTP_CONFLICT = 409;

afterEach(cleanup);

describe("OpenInternationalCard", () => {
  it("shows delayed-data, source attribution, and no-transfer notices, and calls POST /trading/accounts/international", async () => {
    const onOpened = vi.fn();
    let openCalls = 0;
    renderTrading(<OpenInternationalCard onOpened={onOpened} />, [
      route("POST", "/trading/accounts/international", () => {
        openCalls += 1;
        return {
          account: {
            id: INTL_ID,
            kind: "international",
            wallets: [
              { currency: "USD", available: INITIAL_CASH_USD_CENTS, held: 0 },
              { currency: "EUR", available: 0, held: 0 },
              { currency: "GBP", available: 0, held: 0 },
              { currency: "JPY", available: 0, held: 0 },
            ],
            navUsdCents: INITIAL_CASH_USD_CENTS,
          },
        };
      }),
    ]);

    expect(screen.getByText(/15 phút/i)).toBeTruthy();
    expect(screen.getByText(/Alpaca \(IEX\/SIP\), Yahoo Finance/)).toBeTruthy();
    expect(screen.getByText(/không thể chuyển tiền/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Mở tài khoản quốc tế" }));
    await waitFor(() => expect(openCalls).toBe(1));
    expect(onOpened).toHaveBeenCalledTimes(1);
  });

  it("displays Vietnamese error in role=alert when opening fails with 409", async () => {
    renderTrading(<OpenInternationalCard />, [
      route("POST", "/trading/accounts/international", () => {
        return new ApiError({ status: HTTP_CONFLICT, code: "ACCOUNT_INTERNATIONAL_EXISTS" });
      }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Mở tài khoản quốc tế" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Bạn đã có tài khoản quốc tế rồi.");
  });
});

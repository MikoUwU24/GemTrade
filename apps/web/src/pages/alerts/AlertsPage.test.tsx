import type { Alert } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import { problem, renderApp, route, SAMPLE_ME } from "../../auth/test-utils";

const ME_PATH = "/auth/me";
const ALERTS_PATH = "/alerts";
const UNREAD_PATH = "/notifications/unread-count";
const ALERT_ID = "33333333-3333-4333-8333-333333333333";
const PRICE_44500 = 44_500;
const COOLDOWN_300 = 300;
const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;

function makeAlert(overrides: Partial<Alert> = {}): Alert {
  return {
    id: ALERT_ID,
    symbol: "FPT",
    timeframe: "1m",
    condition: {
      all: [{ left: { kind: "price" }, op: ">=", right: { kind: "const", value: PRICE_44500 } }],
    },
    mode: "once",
    cooldownSec: COOLDOWN_300,
    tickPrice: true,
    status: "active",
    note: "Canh mua",
    expiresAt: "2027-03-06T08:30:00.000Z",
    lastFiredAt: null,
    createdAt: "2026-12-06T08:30:00.000Z",
    ...overrides,
  };
}

const baseRoutes = (alerts: readonly Alert[] = []) => [
  route("GET", ME_PATH, () => SAMPLE_ME),
  route("GET", UNREAD_PATH, () => ({ count: 0 })),
  route("GET", ALERTS_PATH, () => ({ alerts })),
];

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AlertsPage — listing and creation errors", () => {
  it("pre-fills symbol from ?symbol=FPT and renders existing alerts with VN expiry", async () => {
    renderApp("/alerts?symbol=FPT", baseRoutes([makeAlert()]));

    const symbolInput = (await screen.findByLabelText("Mã chứng khoán")) as HTMLInputElement;
    expect(symbolInput.value).toBe("FPT");
    expect(await screen.findByText("Giá >= 44.500")).toBeTruthy();
    expect(screen.getByText("06/03/2027 15:30")).toBeTruthy();
    expect(screen.getByText("Đang hoạt động")).toBeTruthy();
  });

  it("shows Vietnamese CROSS_NEEDS_SERIES error in role=alert when API rejects condition", async () => {
    renderApp("/alerts?symbol=FPT", [
      ...baseRoutes(),
      route(
        "POST",
        ALERTS_PATH,
        () =>
          new ApiError({
            status: HTTP_BAD_REQUEST,
            code: "ALERT_CONDITION_INVALID",
            issues: [{ path: "all.0", code: "CROSS_NEEDS_SERIES" }],
          }),
      ),
    ]);

    await screen.findByLabelText("Mã chứng khoán");
    fireEvent.change(screen.getByLabelText("Giá trị vế phải 1"), { target: { value: "44.500" } });
    fireEvent.click(screen.getByRole("button", { name: "Tạo cảnh báo" }));

    const alertBox = await screen.findByRole("alert");
    expect(alertBox.textContent).toContain("cắt");
  });

  it("shows Vietnamese limit error in role=alert on 422 ALERT_LIMIT", async () => {
    renderApp("/alerts?symbol=FPT", [
      ...baseRoutes(),
      route(
        "POST",
        ALERTS_PATH,
        () => new ApiError({ status: HTTP_UNPROCESSABLE, code: "ALERT_LIMIT" }),
      ),
    ]);

    await screen.findByLabelText("Mã chứng khoán");
    fireEvent.change(screen.getByLabelText("Giá trị vế phải 1"), { target: { value: "44.500" } });
    fireEvent.click(screen.getByRole("button", { name: "Tạo cảnh báo" }));

    const alertBox = await screen.findByRole("alert");
    expect(alertBox.textContent).toContain("50 cảnh báo");
  });
});

describe("AlertsPage — pause, resume, and delete", () => {
  it("pauses an alert and shows 409 conflict error if reactivating an expired alert fails", async () => {
    const active = makeAlert({ status: "active" });
    const paused = makeAlert({ status: "paused" });
    let current = active;
    const { send } = renderApp("/alerts", [
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
      route("GET", ALERTS_PATH, () => ({ alerts: [current] })),
      route("PATCH", `${ALERTS_PATH}/${ALERT_ID}`, (options) => {
        const body = options?.body as { status: string };
        if (body.status === "paused") {
          current = paused;
          return paused;
        }
        return new ApiError({ status: HTTP_CONFLICT, code: "ALERT_EXPIRED" });
      }),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "Tạm dừng" }));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("PATCH", `${ALERTS_PATH}/${ALERT_ID}`, {
        body: { status: "paused" },
      }),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Tiếp tục" }));
    const alertBox = await screen.findByRole("alert");
    expect(alertBox.textContent).toContain("hết hạn");
  });

  it("deletes an alert only after confirmation", async () => {
    let alerts = [makeAlert()];
    const { send } = renderApp("/alerts", [
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
      route("GET", ALERTS_PATH, () => ({ alerts })),
      route("DELETE", `${ALERTS_PATH}/${ALERT_ID}`, () => {
        alerts = [];
        return undefined;
      }),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "Xóa" }));
    expect(send).not.toHaveBeenCalledWith("DELETE", `${ALERTS_PATH}/${ALERT_ID}`);

    fireEvent.click(screen.getByRole("button", { name: "Xác nhận xóa" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("DELETE", `${ALERTS_PATH}/${ALERT_ID}`));
  });
});

describe("AlertsPage — status conflict", () => {
  it("handles 409 ALERT_STATUS_CONFLICT on pause gracefully", async () => {
    renderApp("/alerts", [
      ...baseRoutes([makeAlert()]),
      route("PATCH", `${ALERTS_PATH}/${ALERT_ID}`, () => problem("ALERT_STATUS_CONFLICT")),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "Tạm dừng" }));
    const alertBox = await screen.findByRole("alert");
    expect(alertBox.textContent).toContain("Không thể thay đổi trạng thái");
  });
});

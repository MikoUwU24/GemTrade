import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp, route, SAMPLE_ME } from "../../../auth/test-utils";

const ADMIN = { ...SAMPLE_ME, role: "admin" as const };
const INDEX_QUOTES = "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX";
const SOURCE = {
  id: "vietstock-chung-khoan",
  name: "Vietstock",
  region: "vn",
  feedUrl: "https://vietstock.vn/144/chung-khoan.rss",
  language: "vi",
  enabled: true,
  consecutiveFailures: 0,
  lastFetchedAt: null,
  lastError: null,
};
const ITEM = {
  id: "42",
  source: { id: SOURCE.id, name: SOURCE.name },
  region: "vn",
  url: "https://news.test/42",
  title: "VND tăng giá (tin mẫu)",
  summary: "",
  language: "vi",
  publishedAt: "2030-03-08T03:00:00.000Z",
  symbols: ["VND"],
};

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AdminNewsPage (/admin/news, BR-150, BR-153)", () => {
  it("disables a source and removes a wrong tag", async () => {
    const { send } = renderApp("/admin/news", [
      route("GET", "/auth/me", () => ADMIN),
      route("GET", "/notifications/unread-count", () => ({ count: 0 })),
      route("GET", INDEX_QUOTES, () => ({ session: "closed", quotes: [] })),
      route("GET", "/admin/news/sources", () => ({ sources: [SOURCE] })),
      route("PATCH", "/admin/news/sources/vietstock-chung-khoan", () => ({ ...SOURCE, enabled: false })),
      route("GET", "/news?region=vn&limit=20", () => ({ items: [ITEM], nextCursor: null })),
      route("DELETE", "/admin/news/42/symbols/VND", () => null),
    ]);

    fireEvent.click(await screen.findByRole("switch", { name: "Bật nguồn Vietstock" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("PATCH", "/admin/news/sources/vietstock-chung-khoan", { body: { enabled: false } }));

    fireEvent.click(await screen.findByRole("button", { name: "Gỡ mã VND khỏi tin VND tăng giá (tin mẫu)" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("DELETE", "/admin/news/42/symbols/VND"));
  });

  it("turns off a name that tags wrong news (BR-161)", async () => {
    const alias = { symbol: "SAP.DE", alias: "SAP", enabled: true };
    const { send } = renderApp("/admin/news", [
      route("GET", "/auth/me", () => ADMIN),
      route("GET", "/notifications/unread-count", () => ({ count: 0 })),
      route("GET", INDEX_QUOTES, () => ({ session: "closed", quotes: [] })),
      route("GET", "/admin/news/sources", () => ({ sources: [] })),
      route("GET", "/news?region=vn&limit=20", () => ({ items: [], nextCursor: null })),
      route("GET", "/admin/news/aliases?symbol=SAP.DE", () => ({ aliases: [alias] })),
      route("PATCH", "/admin/news/aliases/SAP.DE/SAP", () => ({ ...alias, enabled: false })),
    ]);

    fireEvent.change(await screen.findByLabelText("Mã quốc tế"), { target: { value: " sap.de " } });
    fireEvent.click(screen.getByRole("button", { name: "Xem tên gọi" }));
    fireEvent.click(await screen.findByRole("switch", { name: "Dùng tên SAP cho SAP.DE" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("PATCH", "/admin/news/aliases/SAP.DE/SAP", { body: { enabled: false } }));
  });

  it("refuses non-admins", async () => {
    renderApp("/admin/news", [
      route("GET", "/auth/me", () => SAMPLE_ME),
      route("GET", "/notifications/unread-count", () => ({ count: 0 })),
      route("GET", INDEX_QUOTES, () => ({ session: "closed", quotes: [] })),
    ]);
    expect(await screen.findByText("Không có quyền")).toBeTruthy();
  });
});

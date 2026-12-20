import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route } from "../auth/test-utils";

const REGION_NAV = "Chọn thị trường";
const EXCHANGE_NAV = "Chọn sàn";
const ROUTES = [
  route("GET", "/auth/me", () => problem("UNAUTHENTICATED")),
  route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
];

const linksOf = (nav: HTMLElement) => within(nav).getAllByRole("link");
const namesOf = (nav: HTMLElement) => linksOf(nav).map((link) => link.textContent);
const currentOf = (nav: HTMLElement) => linksOf(nav).filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent);

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("MarketSelector and market routes (BR-200)", () => {
  it("lists four regions and, for the EU, its three exchanges", async () => {
    renderApp("/market/eu/lse", ROUTES);
    const regions = await screen.findByRole("navigation", { name: REGION_NAV });
    expect(namesOf(regions)).toEqual(["VN", "Mỹ", "EU", "Nhật"]);
    expect(currentOf(regions)).toEqual(["EU"]);
    const exchanges = screen.getByRole("navigation", { name: EXCHANGE_NAV });
    expect(namesOf(exchanges)).toEqual(["XETRA", "LSE", "Euronext Paris"]);
    expect(currentOf(exchanges)).toEqual(["LSE"]);
  });

  it("has no second level for a region with one exchange", async () => {
    renderApp("/market/us", ROUTES);
    expect(currentOf(await screen.findByRole("navigation", { name: REGION_NAV }))).toEqual(["Mỹ"]);
    expect(screen.queryByRole("navigation", { name: EXCHANGE_NAV })).toBeNull();
  });

  it("redirects /market/eu to XETRA and /market/vn to the VN overview", async () => {
    const eu = renderApp("/market/eu", ROUTES);
    await waitFor(() => expect(eu.router.state.location.pathname).toBe("/market/eu/xetra"));
    cleanup();
    const vn = renderApp("/market/vn", ROUTES);
    await waitFor(() => expect(vn.router.state.location.pathname).toBe("/market"));
    expect(await screen.findByRole("heading", { name: "Toàn cảnh thị trường" })).toBeTruthy();
  });

  it("shows the not-found page for an unknown exchange", async () => {
    renderApp("/market/eu/zz", ROUTES);
    expect(await screen.findByText("Không tìm thấy trang")).toBeTruthy();
  });

  it("sends a foreign region chosen on the price board to that market's board block", async () => {
    renderApp("/board", ROUTES);
    const regions = await screen.findByRole("navigation", { name: REGION_NAV });
    expect(linksOf(regions).map((link) => link.getAttribute("href"))).toEqual([
      "/board", "/market/us#bang-gia", "/market/eu/xetra#bang-gia", "/market/jp#bang-gia",
    ]);
    expect(currentOf(regions)).toEqual(["VN"]);
  });

  it("opens the same regions from the main menu", async () => {
    renderApp("/terms", ROUTES);
    fireEvent.click(await screen.findByRole("button", { name: "Chọn thị trường trên menu" }));
    expect((await screen.findByRole("link", { name: "Nhật" })).getAttribute("href")).toBe("/market/jp");
  });
});

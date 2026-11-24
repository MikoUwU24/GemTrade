import { MAX_WATCHLIST_SYMBOLS, MAX_WATCHLISTS } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, route, SAMPLE_ME } from "../auth/test-utils";
import { LIST_ID, makeWatchlist, renderSymbolWatchlist } from "./watchlist-test-utils";

const verifiedMe = route("GET", "/auth/me", () => SAMPLE_ME);
const listRoute = (...lists: ReturnType<typeof makeWatchlist>[]) =>
  route("GET", WATCHLISTS_URL, () => ({ watchlists: lists }));
const SYMBOLS_WITH_FPT = ["VNM", "FPT"];
const LIST_NAME = "Của tôi";
const ADD_LABEL = "+ Watchlist";
const LIST_URL = `/watchlists/${LIST_ID}`;
const WATCHLISTS_URL = "/watchlists";
const FIRST_VERSION = 3;
const NEXT_VERSION = 4;
const CONFLICT_VERSION = 5;
const LIST_FETCHES_AFTER_CONFLICT = 2;
const ID_PAD = 12;
const addButton = () => screen.findByRole("button", { name: ADD_LABEL });
/** The button stays disabled until the lists have loaded, so wait for it to enable. */
async function clickAdd() {
  const button = await addButton();
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("WatchlistPanel", () => {
  it("adds FPT with the list's current version in If-Match", async () => {
    const saved = makeWatchlist({ symbols: SYMBOLS_WITH_FPT, version: NEXT_VERSION });
    const { send } = renderSymbolWatchlist([
      verifiedMe,
      listRoute(makeWatchlist()),
      route("PUT", LIST_URL, () => saved),
    ]);

    await clickAdd();

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("PUT", LIST_URL, {
        body: { name: LIST_NAME, symbols: SYMBOLS_WITH_FPT },
        headers: { "If-Match": `"${FIRST_VERSION}"` },
      }),
    );
    expect(await screen.findByRole("link", { name: "FPT" })).toBeTruthy();
  });

  it("on 412 refetches the lists and shows the conflict toast", async () => {
    let version = FIRST_VERSION;
    const { send } = renderSymbolWatchlist([
      verifiedMe,
      route("GET", WATCHLISTS_URL, () => ({ watchlists: [makeWatchlist({ version })] })),
      route("PUT", LIST_URL, () => {
        version = CONFLICT_VERSION;
        return problem("WATCHLIST_VERSION_CONFLICT");
      }),
    ]);

    await clickAdd();

    expect(await screen.findByText("Danh sách đã được thay đổi ở nơi khác")).toBeTruthy();
    await waitFor(() => {
      const listCalls = send.mock.calls.filter(([method, path]) => method === "GET" && path === WATCHLISTS_URL);
      expect(listCalls).toHaveLength(LIST_FETCHES_AFTER_CONFLICT);
    });
  });

  it("creates 'Danh sách 1' holding the symbol when the user has no list", async () => {
    const { send } = renderSymbolWatchlist([
      verifiedMe,
      listRoute(),
      route("POST", WATCHLISTS_URL, () => makeWatchlist({ name: "Danh sách 1", symbols: ["FPT"] })),
    ]);

    await clickAdd();

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("POST", WATCHLISTS_URL, {
        body: { name: "Danh sách 1", symbols: ["FPT"] },
      }),
    );
  });

});

describe("WatchlistPanel limits", () => {
  it("disables adding at the symbol cap with a tooltip", async () => {
    const symbols = Array.from({ length: MAX_WATCHLIST_SYMBOLS }, (_, index) => `S${index}`);
    renderSymbolWatchlist([verifiedMe, listRoute(makeWatchlist({ symbols }))]);

    const button = await addButton();
    await waitFor(() => expect(button).toHaveProperty("disabled", true));
    expect(button.getAttribute("title")).toBe("Tối đa 100 mã");
  });

  it("labels symbols that can no longer be traded", async () => {
    const delisted = makeWatchlist();
    renderSymbolWatchlist([
      verifiedMe,
      listRoute({ ...delisted, items: [{ symbol: "OLD", position: 0, tradable: false }] }),
    ]);

    expect(await screen.findByText("Không còn giao dịch")).toBeTruthy();
  });

  it("blocks creating an eleventh list in the UI", async () => {
    const lists = Array.from({ length: MAX_WATCHLISTS }, (_, index) =>
      makeWatchlist({ id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(ID_PAD, "0")}`, name: `L${index}` }),
    );
    renderSymbolWatchlist([verifiedMe, listRoute(...lists)]);

    expect(await screen.findByText("Tối đa 10 danh sách")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tạo danh sách" })).toHaveProperty("disabled", true);
  });

});

describe("WatchlistPanel list", () => {
  it("navigates to the symbol page when a symbol is clicked", async () => {
    const { router } = renderSymbolWatchlist([verifiedMe, listRoute(makeWatchlist())]);

    fireEvent.click(await screen.findByRole("link", { name: "VNM" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/symbol/VNM"));
  });

  it("removes a symbol from the list", async () => {
    const { send } = renderSymbolWatchlist([
      verifiedMe,
      listRoute(makeWatchlist({ symbols: ["VNM", "HPG"] })),
      route("PUT", LIST_URL, () => makeWatchlist({ version: NEXT_VERSION })),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "Xóa VNM" }));

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("PUT", LIST_URL, {
        body: { name: LIST_NAME, symbols: ["HPG"] },
        headers: { "If-Match": `"${FIRST_VERSION}"` },
      }),
    );
  });

  it("blocks further changes while a removal is still saving", async () => {
    let finishSave: () => void = () => undefined;
    const { send } = renderSymbolWatchlist([
      verifiedMe,
      listRoute(makeWatchlist({ symbols: ["VNM", "HPG"] })),
      route("PUT", LIST_URL, () => new Promise<unknown>((resolve) => {
        finishSave = () => resolve(makeWatchlist({ symbols: ["HPG"], version: NEXT_VERSION }));
      })),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "Xóa VNM" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Xóa HPG" })).toHaveProperty("disabled", true));
    fireEvent.click(screen.getByRole("button", { name: "Xóa HPG" }));
    expect(screen.getByRole("button", { name: ADD_LABEL })).toHaveProperty("disabled", true);
    expect(send.mock.calls.filter(([method]) => method === "PUT")).toHaveLength(1);
    finishSave();
    await waitFor(() => expect(screen.getByRole("button", { name: "Xóa HPG" })).toHaveProperty("disabled", false));
  });

  it("renders nothing for a signed-in user who has not verified email", async () => {
    const { send } = renderSymbolWatchlist([
      route("GET", "/auth/me", () => ({ ...SAMPLE_ME, emailVerified: false })),
    ]);

    await waitFor(() => expect(send).toHaveBeenCalledWith("GET", "/auth/me"));
    expect(screen.queryByRole("button", { name: "+ Watchlist" })).toBeNull();
    expect(send).not.toHaveBeenCalledWith("GET", WATCHLISTS_URL);
  });
});

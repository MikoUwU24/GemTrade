import { DEFAULT_BOARD_COLUMNS } from "@gemtrade/contracts";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, route, SAMPLE_ME } from "../../../auth/test-utils";
import { renderWithApi } from "../../symbol/tabs/test-render";
import { visibleColumns } from "../board-columns";
import { BoardColumnsPanel } from "./BoardColumnsPanel";
import { BOARD_COLUMNS_STORAGE_KEY, SAVE_DEBOUNCE_MS, useBoardColumns } from "./use-board-columns";

const SETTINGS = { publicPerformance: false, startPage: "dashboard", boardColumns: null, onboardingDone: true };

function Probe() {
  const { columns, dispatch } = useBoardColumns();
  return (
    <>
      <BoardColumnsPanel columns={columns} dispatch={dispatch} />
      <output>{visibleColumns(columns).join(",")}</output>
    </>
  );
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function hideVolume() {
  fireEvent.click(screen.getByRole("button", { name: "Cột" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Tổng KL" }));
  await advance(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useBoardColumns (F-28, BR-145)", () => {
  it("a signed-in user's change is PUT to /me/settings 500 ms after the last edit", async () => {
    const { send } = renderWithApi(<Probe />, [
      route("GET", "/auth/me", () => SAMPLE_ME),
      route("GET", "/me/settings", () => SETTINGS),
      route("PUT", "/me/settings", (options) => ({ ...SETTINGS, ...(options?.body as object) })),
    ]);
    await advance(0);
    await hideVolume();
    expect(screen.getByRole("status").textContent).not.toContain("volume");
    await advance(SAVE_DEBOUNCE_MS - 1);
    expect(send).not.toHaveBeenCalledWith("PUT", "/me/settings", expect.anything());
    await advance(1);
    expect(send).toHaveBeenCalledWith("PUT", "/me/settings", { body: { boardColumns: { order: DEFAULT_BOARD_COLUMNS.order, hidden: ["volume"] } } });
    expect(localStorage.getItem(BOARD_COLUMNS_STORAGE_KEY)).toBeNull();
  });

  it("a guest's change is stored under gemtrade:board-columns", async () => {
    renderWithApi(<Probe />, [route("GET", "/auth/me", () => problem("UNAUTHENTICATED"))]);
    await advance(0);
    await hideVolume();
    expect(JSON.parse(localStorage.getItem(BOARD_COLUMNS_STORAGE_KEY) ?? "null")).toEqual({ order: DEFAULT_BOARD_COLUMNS.order, hidden: ["volume"] });
  });

  it("falls back to the defaults when localStorage throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    renderWithApi(<Probe />, [route("GET", "/auth/me", () => problem("UNAUTHENTICATED"))]);
    await advance(0);
    expect(screen.getByRole("status").textContent).toBe(DEFAULT_BOARD_COLUMNS.order.join(","));
    await hideVolume();
    expect(screen.getByRole("status").textContent).not.toContain("volume");
  });
});

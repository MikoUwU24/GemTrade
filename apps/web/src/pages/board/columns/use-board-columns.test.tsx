import { DEFAULT_BOARD_COLUMNS } from "@gemtrade/contracts";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, route, SAMPLE_ME } from "../../../auth/test-utils";
import { renderWithApi } from "../../symbol/tabs/test-render";
import { visibleColumns } from "../board-columns";
import { BoardColumnsPanel } from "./BoardColumnsPanel";
import { BOARD_COLUMNS_STORAGE_KEY, SAVE_DEBOUNCE_MS, useBoardColumns } from "./use-board-columns";

const SETTINGS_PATH = "/me/settings";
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
// /auth/me, then /me/settings: the panel accepts edits only once the account's layout has loaded.
const SETTLE_STEP_MS = 10;
const SETTLE_ROUNDS = 5;
const settle = async () => {
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) await advance(SETTLE_STEP_MS);
};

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

describe("useBoardColumns (F-28, spec §6.2)", () => {
  it("a signed-in user's change is PUT to /me/settings 500 ms after the last edit", async () => {
    const { send } = renderWithApi(<Probe />, [
      route("GET", "/auth/me", () => SAMPLE_ME),
      route("GET", SETTINGS_PATH, () => SETTINGS),
      route("PUT", SETTINGS_PATH, (options) => ({ ...SETTINGS, ...(options?.body as object) })),
    ]);
    await settle();
    await hideVolume();
    expect(screen.getByRole("status").textContent).not.toContain("volume");
    await advance(SAVE_DEBOUNCE_MS - 1);
    expect(send).not.toHaveBeenCalledWith("PUT", SETTINGS_PATH, expect.anything());
    await advance(1);
    expect(send).toHaveBeenCalledWith("PUT", SETTINGS_PATH, { body: { boardColumns: { order: DEFAULT_BOARD_COLUMNS.order, hidden: ["volume"] } } });
    expect(localStorage.getItem(BOARD_COLUMNS_STORAGE_KEY)).toBeNull();
  });

  it("a change still waiting when the board unmounts is saved, not dropped", async () => {
    const { send, unmount } = renderWithApi(<Probe />, [
      route("GET", "/auth/me", () => SAMPLE_ME),
      route("GET", SETTINGS_PATH, () => SETTINGS),
      route("PUT", SETTINGS_PATH, (options) => ({ ...SETTINGS, ...(options?.body as object) })),
    ]);
    await settle();
    await hideVolume();
    unmount();
    expect(send).toHaveBeenCalledWith("PUT", SETTINGS_PATH, { body: { boardColumns: { order: DEFAULT_BOARD_COLUMNS.order, hidden: ["volume"] } } });
  });

  it("a guest's change is stored under gemtrade:board-columns", async () => {
    renderWithApi(<Probe />, [route("GET", "/auth/me", () => problem("UNAUTHENTICATED"))]);
    await settle();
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

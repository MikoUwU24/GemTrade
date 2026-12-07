import {
  SCREENER_PRESETS,
  type SavedScreen,
  type ScreenCondition,
  type ScreenerFieldInfo,
  type ScreenQuery,
  type ScreenResult,
} from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME } from "../../auth/test-utils";

const ME_PATH = "/auth/me";
const UNREAD_PATH = "/notifications/unread-count";
const FIELDS_PATH = "/screener/fields";
const PRESETS_PATH = "/screener/presets";
const RUN_PATH = "/screener/run";
const EXPORT_PATH = "/screener/export.csv";
const SAVED_PATH = "/screener/saved";
const SAVED_ID = "44444444-4444-4444-8444-444444444444";
const INVALID_SAVED_ID = "55555555-5555-4555-8555-555555555555";

const SAMPLE_FIELDS: readonly ScreenerFieldInfo[] = [
  { id: "price", kind: "numeric", unit: "price", group: "technical", appliesTo: null, priceDependent: true },
  { id: "market_cap", kind: "numeric", unit: "vnd", group: "fundamental", appliesTo: null, priceDependent: true },
  { id: "pe", kind: "numeric", unit: "ratio", group: "fundamental", appliesTo: null, priceDependent: true },
  { id: "pb", kind: "numeric", unit: "ratio", group: "fundamental", appliesTo: null, priceDependent: true },
  { id: "roe", kind: "numeric", unit: "ratio", group: "fundamental", appliesTo: null, priceDependent: false },
  { id: "avg_traded_value_20d", kind: "numeric", unit: "vnd", group: "technical", appliesTo: null, priceDependent: false },
  { id: "exchange", kind: "enum", unit: "none", group: "descriptive", appliesTo: null, priceDependent: false },
  { id: "golden_cross_5d", kind: "boolean", unit: "none", group: "technical", appliesTo: null, priceDependent: false },
];

const SAMPLE_RESULT: ScreenResult = {
  asOf: "2026-12-07",
  total: 2,
  offset: 0,
  limit: 50,
  rows: [
    {
      symbol: "FPT",
      exchange: "HOSE",
      kind: "stock",
      companyType: "normal",
      industry: "Technology",
      priceSource: "live",
      values: {
        price: 130_000,
        market_cap: 180_000_000_000_000,
        pe: 18.5,
        pb: 4.2,
        roe: 0.245,
        avg_traded_value_20d: 350_000_000_000,
      },
    },
    {
      symbol: "VCB",
      exchange: "HOSE",
      kind: "stock",
      companyType: "bank",
      industry: "Banking",
      priceSource: "eod",
      values: {
        price: 92_000,
        market_cap: 510_000_000_000_000,
        pe: null,
        pb: 2.8,
        roe: 0.21,
        avg_traded_value_20d: 120_000_000_000,
      },
    },
  ],
};

function makeSavedScreen(overrides: Partial<SavedScreen> = {}): SavedScreen {
  return {
    id: SAVED_ID,
    name: "Cổ phiếu giá trị",
    query: SCREENER_PRESETS[0]!.query,
    invalidReason: null,
    notifyOnChange: false,
    createdAt: "2026-12-07T01:00:00.000Z",
    updatedAt: "2026-12-07T01:00:00.000Z",
    ...overrides,
  };
}

function baseRoutes(options: {
  readonly authenticated?: boolean;
  readonly savedScreens?: readonly SavedScreen[];
  readonly result?: ScreenResult;
} = {}) {
  const { authenticated = true, savedScreens = [], result = SAMPLE_RESULT } = options;
  return [
    route("GET", ME_PATH, () => (authenticated ? SAMPLE_ME : problem("UNAUTHENTICATED"))),
    route("GET", UNREAD_PATH, () => ({ count: 0 })),
    route("GET", FIELDS_PATH, () => ({ fields: SAMPLE_FIELDS })),
    route("GET", PRESETS_PATH, () => ({ presets: [...SCREENER_PRESETS] })),
    route("POST", RUN_PATH, () => result),
    route("GET", SAVED_PATH, () => ({ screens: savedScreens })),
  ];
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ScreenerPage — condition builder rules", () => {
  it("only offers the 'in' operator when an enum field is selected", async () => {
    renderApp("/screener", baseRoutes());

    const addButton = (await screen.findByRole("button", { name: "Thêm điều kiện" })) as HTMLButtonElement;
    await waitFor(() => expect(addButton.disabled).toBe(false));
    fireEvent.click(addButton);

    const fieldSelect = (await screen.findByLabelText("Trường điều kiện 1")) as HTMLSelectElement;
    fireEvent.change(fieldSelect, { target: { value: "exchange" } });

    await waitFor(() => {
      const operatorSelect = screen.getByLabelText("Toán tử điều kiện 1") as HTMLSelectElement;
      const optionValues = [...operatorSelect.options].map((option) => option.value);
      expect(optionValues).toEqual(["in"]);
    });
  });

  it("disables the add-condition button once 10 conditions are present", async () => {
    const tenConditions: ScreenCondition[] = Array.from({ length: 10 }, () => ({
      field: "pe" as const,
      op: "lt" as const,
      value: 15,
    }));
    const encoded = encodeURIComponent(JSON.stringify(tenConditions));
    renderApp(`/screener?c=${encoded}`, baseRoutes());

    await screen.findByLabelText("Trường điều kiện 10");
    const addButton = screen.getByRole("button", { name: "Thêm điều kiện" }) as HTMLButtonElement;
    expect(addButton.disabled).toBe(true);
  });

  it("syncs numeric input when preset changes externally and keeps between min intact while typing multi-digit max", async () => {
    const initial: ScreenCondition[] = [{ field: "pe", op: "between", min: 10, max: 20 }];
    const encoded = encodeURIComponent(JSON.stringify(initial));
    const { send } = renderApp(`/screener?c=${encoded}`, baseRoutes());

    const minInput = (await screen.findByLabelText("Giá trị tối thiểu 1")) as HTMLInputElement;
    const maxInput = screen.getByLabelText("Giá trị tối đa 1") as HTMLInputElement;
    expect(minInput.value).toBe("10");
    expect(maxInput.value).toBe("20");

    // Typing "1" on the way to "15" must NOT clamp min down to 1.
    fireEvent.change(maxInput, { target: { value: "1" } });
    expect(minInput.value).toBe("10");
    fireEvent.change(maxInput, { target: { value: "15" } });
    await waitFor(() => {
      const runCalls = send.mock.calls.filter(([method, path]) => method === "POST" && path === RUN_PATH);
      const lastBody = runCalls.at(-1)?.[2]?.body as ScreenQuery | undefined;
      expect(lastBody?.conditions).toEqual([{ field: "pe", op: "between", min: 10, max: 15 }]);
    });

    // Loading a preset with the same field at index 0 updates the input value in DOM.
    fireEvent.click(screen.getByRole("button", { name: "Giá trị" }));
    const syncedValueInput = (await screen.findByLabelText("Giá trị điều kiện 1")) as HTMLInputElement;
    await waitFor(() => expect(syncedValueInput.value).toBe("12"));
  });
});

describe("ScreenerPage — results table formatting", () => {
  it("displays '—' for null cells, '%' for ratio percentage fields, and a live indicator for priceSource=live", async () => {
    renderApp("/screener", baseRoutes());

    const vcbLink = await screen.findByRole("link", { name: "VCB" });
    const vcbRow = vcbLink.closest("tr");
    expect(vcbRow).not.toBeNull();
    expect(within(vcbRow!).getByText("—")).toBeTruthy();

    const fptLink = screen.getByRole("link", { name: "FPT" });
    const fptRow = fptLink.closest("tr");
    expect(fptRow).not.toBeNull();
    expect(within(fptRow!).getByText("24,5%")).toBeTruthy();
    expect(within(fptRow!).getByTitle("Giá trực tiếp")).toBeTruthy();
  });

  it("loads preset query when clicking a preset chip", async () => {
    const { send } = renderApp("/screener", baseRoutes());

    const valueChip = await screen.findByRole("button", { name: "Giá trị" });
    fireEvent.click(valueChip);

    await waitFor(() => {
      const runCalls = send.mock.calls.filter(([method, path]) => method === "POST" && path === RUN_PATH);
      const lastBody = runCalls.at(-1)?.[2]?.body as ScreenQuery | undefined;
      expect(lastBody?.conditions).toEqual(SCREENER_PRESETS[0]!.query.conditions);
    });
  });
});

describe("ScreenerPage — saved screens and auth gating", () => {
  it("shows Vietnamese 409 SCREEN_LIMIT_REACHED error in role=alert when saving the 21st screen", async () => {
    renderApp("/screener", [
      ...baseRoutes(),
      route("POST", SAVED_PATH, () => problem("SCREEN_LIMIT_REACHED")),
    ]);

    const nameInput = await screen.findByLabelText("Tên bộ lọc");
    fireEvent.change(nameInput, { target: { value: "Bộ lọc thứ 21" } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu bộ lọc" }));

    const alertBox = await screen.findByRole("alert");
    expect(alertBox.textContent).toContain("20 bộ lọc");
  });

  it("shows results table to unauthenticated users but hides CSV export and save controls", async () => {
    renderApp("/screener", baseRoutes({ authenticated: false }));

    expect(await screen.findByRole("link", { name: "FPT" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Xuất CSV" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Lưu bộ lọc" })).toBeNull();
    expect(screen.queryByLabelText("Tên bộ lọc")).toBeNull();
  });
});

describe("ScreenerPage — CSV export and saved screen management", () => {
  it("exports CSV for verified users via POST /screener/export.csv without breaking URL constructor", async () => {
    class StubUrl extends URL {
      static override createObjectURL = vi.fn(() => "blob:csv");
      static override revokeObjectURL = vi.fn();
    }
    vi.stubGlobal("URL", StubUrl);
    const { sendBlob } = renderApp("/screener", [
      ...baseRoutes(),
      route("POST", EXPORT_PATH, () => "symbol,pe\nFPT,18.5\n"),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "Xuất CSV" }));
    await waitFor(() => expect(sendBlob).toHaveBeenCalledWith("POST", EXPORT_PATH, expect.anything()));
    expect(new URL("https://example.com/screener").pathname).toBe("/screener");
  });

  it("toggles notifyOnChange, renames, and deletes a saved screen", async () => {
    const saved = makeSavedScreen();
    let screens: SavedScreen[] = [saved];
    const { send } = renderApp("/screener", [
      ...baseRoutes({ savedScreens: screens }).filter((item) => item.path !== SAVED_PATH),
      route("GET", SAVED_PATH, () => ({ screens })),
      route("PUT", `${SAVED_PATH}/${SAVED_ID}`, (options) => {
        const body = options?.body as { name: string; query: ScreenQuery; notifyOnChange: boolean };
        const updated: SavedScreen = { ...saved, ...body };
        screens = [updated];
        return updated;
      }),
      route("DELETE", `${SAVED_PATH}/${SAVED_ID}`, () => {
        screens = [];
        return undefined;
      }),
    ]);

    fireEvent.click(await screen.findByLabelText("Theo dõi thay đổi Cổ phiếu giá trị"));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("PUT", `${SAVED_PATH}/${SAVED_ID}`, expect.objectContaining({ body: expect.objectContaining({ notifyOnChange: true }) })),
    );

    fireEvent.click(screen.getByRole("button", { name: "Đổi tên Cổ phiếu giá trị" }));
    fireEvent.change(screen.getByLabelText("Đổi tên Cổ phiếu giá trị"), { target: { value: "Giá trị mới" } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("PUT", `${SAVED_PATH}/${SAVED_ID}`, expect.objectContaining({ body: expect.objectContaining({ name: "Giá trị mới" }) })),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Xóa Giá trị mới" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("DELETE", `${SAVED_PATH}/${SAVED_ID}`));
  });
});

describe("ScreenerPage — invalid saved screen (Ruling 3)", () => {
  it("renders invalid saved screens as 'Bộ lọc không còn hợp lệ' without a run button and still allows deletion", async () => {
    const broken: SavedScreen = makeSavedScreen({
      id: INVALID_SAVED_ID,
      name: "Bộ lọc cũ lỗi",
      query: null,
      invalidReason: "conditions.0.field: Invalid option",
      notifyOnChange: true,
    });
    let screens: SavedScreen[] = [broken];

    const { send } = renderApp("/screener", [
      ...baseRoutes({ savedScreens: screens }).filter((item) => item.path !== SAVED_PATH),
      route("GET", SAVED_PATH, () => ({ screens })),
      route("DELETE", `${SAVED_PATH}/${INVALID_SAVED_ID}`, () => {
        screens = [];
        return undefined;
      }),
    ]);

    expect(await screen.findByText("Bộ lọc không còn hợp lệ")).toBeTruthy();
    expect(screen.getByText("Bộ lọc cũ lỗi")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Bộ lọc cũ lỗi" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Đổi tên Bộ lọc cũ lỗi" })).toBeNull();
    expect(screen.queryByLabelText("Theo dõi thay đổi Bộ lọc cũ lỗi")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Xóa Bộ lọc cũ lỗi" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("DELETE", `${SAVED_PATH}/${INVALID_SAVED_ID}`));
  });
});

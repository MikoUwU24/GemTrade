import type { AdminSeasonEntry, Me, Season } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME } from "../../../auth/test-utils";
import { createDefaultSeasonForm, parseSeasonFormPayload } from "./season-form";

const ADMIN_SEASONS_PATH = "/admin/seasons";
const UPCOMING_SEASON_NAME = "Giải Mùa Thu";

const ADMIN_ME: Me = {
  ...SAMPLE_ME,
  id: "11111111-1111-4111-8111-111111111999",
  email: "admin@example.com",
  nickname: "admin_gem",
  role: "admin",
};

const SEASON_UPCOMING_ID = "10000000-0000-4000-8000-000000000011";
const SEASON_RUNNING_ID = "10000000-0000-4000-8000-000000000012";
const SEASON_FINISHED_ID = "10000000-0000-4000-8000-000000000013";
const SEASON_CANCELLED_ID = "10000000-0000-4000-8000-000000000014";
const SEASON_CREATED_ID = "10000000-0000-4000-8000-000000000015";
const USER_ACTIVE_ID = "20000000-0000-4000-8000-000000000001";
const USER_DISQUALIFIED_ID = "20000000-0000-4000-8000-000000000002";
const ACCOUNT_ACTIVE_ID = "30000000-0000-4000-8000-000000000001";
const ACCOUNT_DISQUALIFIED_ID = "30000000-0000-4000-8000-000000000002";
const CREATED_INITIAL_CASH = 1_500_000_000;
const UPDATED_INITIAL_CASH = 2_000_000_000;

const UPCOMING_SEASON: Season = {
  id: SEASON_UPCOMING_ID,
  name: UPCOMING_SEASON_NAME,
  market: "vn",
  startsOn: "2030-09-01",
  endsOn: "2030-10-01",
  accountKind: "base",
  initialCash: 1_000_000_000,
  rules: {},
  status: "upcoming",
  createdAt: "2030-08-01T00:00:00.000Z",
  cancelledAt: null,
};

const RUNNING_SEASON: Season = {
  ...UPCOMING_SEASON,
  id: SEASON_RUNNING_ID,
  name: "Giải Đang Chạy",
  startsOn: "2030-07-01",
  endsOn: "2030-07-31",
  status: "running",
};

const FINISHED_SEASON: Season = {
  ...UPCOMING_SEASON,
  id: SEASON_FINISHED_ID,
  name: "Giải Đã Kết Thúc",
  startsOn: "2030-05-01",
  endsOn: "2030-05-31",
  status: "finished",
};

const CANCELLED_SEASON: Season = {
  ...UPCOMING_SEASON,
  id: SEASON_CANCELLED_ID,
  name: "Giải Đã Hủy",
  startsOn: "2030-08-01",
  endsOn: "2030-08-31",
  status: "cancelled",
  cancelledAt: "2030-07-20T00:00:00.000Z",
};

const SAMPLE_ENTRIES: readonly AdminSeasonEntry[] = [
  {
    seasonId: SEASON_UPCOMING_ID,
    userId: USER_ACTIVE_ID,
    email: "trader1@example.com",
    nickname: "trader_one",
    accountId: ACCOUNT_ACTIVE_ID,
    status: "active",
    disqualifiedReason: null,
    createdAt: "2030-08-05T00:00:00.000Z",
  },
  {
    seasonId: SEASON_UPCOMING_ID,
    userId: USER_DISQUALIFIED_ID,
    email: "trader2@example.com",
    nickname: "trader_two",
    accountId: ACCOUNT_DISQUALIFIED_ID,
    status: "disqualified",
    disqualifiedReason: "Gian lận tài khoản",
    createdAt: "2030-08-06T00:00:00.000Z",
  },
];

function adminRoutes(extra: ReturnType<typeof route>[] = []) {
  return [
    ...extra,
    route("GET", "/notifications/unread-count", () => ({ count: 0 })),
    route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
    route("GET", "/auth/me", () => ADMIN_ME),
    route("GET", "/seasons", () => ({
      seasons: [UPCOMING_SEASON, RUNNING_SEASON, FINISHED_SEASON, CANCELLED_SEASON],
    })),
  ];
}

function getRowForSeason(seasonName: string): HTMLElement {
  const cell = screen.getByText(seasonName);
  const row = cell.closest("tr");
  if (!row) throw new Error(`Missing table row for ${seasonName}`);
  return row;
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AdminSeasonsPage — access control and navigation", () => {
  it("renders 'Không có quyền' and makes zero admin API calls when non-admin visits /admin/seasons", async () => {
    const { send } = renderApp(ADMIN_SEASONS_PATH, [
      route("GET", "/notifications/unread-count", () => ({ count: 0 })),
      route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
      route("GET", "/auth/me", () => SAMPLE_ME),
    ]);

    expect(await screen.findByText("Không có quyền")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Quản trị mùa giải" })).toBeNull();

    const calledAdminOrSeason = send.mock.calls.some(
      ([, path]) => typeof path === "string" && (path.startsWith("/admin/") || path.startsWith("/seasons")),
    );
    expect(calledAdminOrSeason).toBe(false);
  });

  it("shows header link to /admin/seasons when signed-in user is admin", async () => {
    renderApp("/seasons", [
      route("GET", "/notifications/unread-count", () => ({ count: 0 })),
      route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
      route("GET", "/auth/me", () => ADMIN_ME),
      route("GET", "/seasons", () => ({ seasons: [] })),
    ]);

    const adminLink = await screen.findByRole("link", { name: "Quản trị mùa giải" });
    expect(adminLink.getAttribute("href")).toBe(ADMIN_SEASONS_PATH);
  });

  it("redirects guest to /login via RequireAuth", async () => {
    renderApp(ADMIN_SEASONS_PATH, [
      route("GET", "/notifications/unread-count", () => ({ count: 0 })),
      route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
      route("GET", "/auth/me", () => problem("UNAUTHENTICATED")),
    ]);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Đăng nhập" })).toBeTruthy());
  });
});

describe("AdminSeasonsPage — create season", () => {
  it("auto-populates endsOn as startsOn + 1 calendar month and submits POST /admin/seasons with vi-VN initialCash", async () => {
    const createdSeason: Season = {
      ...UPCOMING_SEASON,
      id: SEASON_CREATED_ID,
      name: "Giải Mùa Đông",
      startsOn: "2030-01-31",
      endsOn: "2030-02-28",
      accountKind: "derivatives",
      initialCash: CREATED_INITIAL_CASH,
    };

    const { send } = renderApp(
      ADMIN_SEASONS_PATH,
      adminRoutes([route("POST", ADMIN_SEASONS_PATH, () => createdSeason)]),
    );

    const nameInput = await screen.findByLabelText("Tên mùa giải");
    const startsOnInput = screen.getByLabelText("Ngày bắt đầu") as HTMLInputElement;
    const endsOnInput = screen.getByLabelText("Ngày kết thúc") as HTMLInputElement;
    const kindSelect = screen.getByLabelText("Loại tài khoản") as HTMLSelectElement;
    const cashInput = screen.getByLabelText("Vốn ban đầu (đ)") as HTMLInputElement;

    expect(cashInput.value).toBe("1.000.000.000");

    fireEvent.change(kindSelect, { target: { value: "derivatives" } });
    expect(cashInput.value).toBe("500.000.000");

    fireEvent.change(startsOnInput, { target: { value: "2030-06-01" } });
    expect(endsOnInput.value).toBe("2030-07-01");

    fireEvent.change(startsOnInput, { target: { value: "2030-01-31" } });
    expect(endsOnInput.value).toBe("2030-02-28");

    fireEvent.change(nameInput, { target: { value: "Giải Mùa Đông" } });
    fireEvent.change(cashInput, { target: { value: "1.500.000.000" } });

    fireEvent.click(screen.getByRole("button", { name: "Tạo mùa giải" }));

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("POST", ADMIN_SEASONS_PATH, {
        body: {
          market: "vn",
          name: "Giải Mùa Đông",
          startsOn: "2030-01-31",
          endsOn: "2030-02-28",
          accountKind: "derivatives",
          initialCash: CREATED_INITIAL_CASH,
          rules: {},
        },
      }),
    );
  });
});

describe("AdminSeasonsPage — season of another market (BR-199)", () => {
  it("hides the account kind, switches the currency and sends minor units", async () => {
    const { send } = renderApp(
      ADMIN_SEASONS_PATH,
      adminRoutes([route("POST", ADMIN_SEASONS_PATH, () => UPCOMING_SEASON)]),
    );
    fireEvent.change(await screen.findByLabelText("Sàn"), { target: { value: "lse" } });
    expect(screen.queryByLabelText("Loại tài khoản")).toBeNull();
    const cash = screen.getByLabelText("Vốn ban đầu (GBP)") as HTMLInputElement;
    expect(cash.value).toBe("100.000");

    fireEvent.change(cash, { target: { value: "50.000,50" } });
    fireEvent.change(screen.getByLabelText("Tên mùa giải"), { target: { value: "Giải London" } });
    fireEvent.change(screen.getByLabelText("Ngày bắt đầu"), { target: { value: "2030-06-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Tạo mùa giải" }));

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("POST", ADMIN_SEASONS_PATH, {
        body: {
          market: "lse",
          name: "Giải London",
          startsOn: "2030-06-01",
          endsOn: "2030-07-01",
          accountKind: "international",
          initialCash: 5_000_050,
          rules: {},
        },
      }),
    );
  });
});

describe("AdminSeasonsPage — locked non-upcoming seasons", () => {
  it("disables edit and cancel controls for running, finished, and cancelled seasons", async () => {
    renderApp(ADMIN_SEASONS_PATH, adminRoutes());

    expect(await screen.findByText(UPCOMING_SEASON_NAME)).toBeTruthy();

    for (const lockedName of ["Giải Đang Chạy", "Giải Đã Kết Thúc", "Giải Đã Hủy"]) {
      const row = getRowForSeason(lockedName);
      expect(within(row).getByRole("button", { name: "Chỉnh sửa" })).toHaveProperty("disabled", true);
      expect(within(row).getByRole("button", { name: "Hủy mùa giải" })).toHaveProperty("disabled", true);
      expect(within(row).getByText("Đã khóa")).toBeTruthy();
    }
  });
});

describe("AdminSeasonsPage — edit upcoming", () => {
  it("allows editing an upcoming season via PUT /admin/seasons/:id", async () => {
    const { send } = renderApp(
      ADMIN_SEASONS_PATH,
      adminRoutes([
        route("PUT", `${ADMIN_SEASONS_PATH}/${SEASON_UPCOMING_ID}`, () => ({
          ...UPCOMING_SEASON,
          name: "Giải Mùa Thu Sửa",
          initialCash: UPDATED_INITIAL_CASH,
        })),
      ]),
    );

    const upcomingRow = await waitFor(() => getRowForSeason(UPCOMING_SEASON_NAME));
    const editButton = within(upcomingRow).getByRole("button", { name: "Chỉnh sửa" });
    expect(editButton).toHaveProperty("disabled", false);

    fireEvent.click(editButton);
    fireEvent.change(screen.getByLabelText("Tên mùa giải"), { target: { value: "Giải Mùa Thu Sửa" } });
    fireEvent.change(screen.getByLabelText("Vốn ban đầu (đ)"), { target: { value: "2.000.000.000" } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu thay đổi" }));

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("PUT", `${ADMIN_SEASONS_PATH}/${SEASON_UPCOMING_ID}`, {
        body: {
          market: "vn",
          name: "Giải Mùa Thu Sửa",
          startsOn: UPCOMING_SEASON.startsOn,
          endsOn: UPCOMING_SEASON.endsOn,
          accountKind: UPCOMING_SEASON.accountKind,
          initialCash: UPDATED_INITIAL_CASH,
          rules: {},
        },
      }),
    );
  });
});

describe("AdminSeasonsPage — cancel upcoming", () => {
  it("allows cancelling an upcoming season via POST /admin/seasons/:id/cancel", async () => {
    const { send } = renderApp(
      ADMIN_SEASONS_PATH,
      adminRoutes([
        route("POST", `${ADMIN_SEASONS_PATH}/${SEASON_UPCOMING_ID}/cancel`, () => ({
          ...UPCOMING_SEASON,
          status: "cancelled",
          cancelledAt: "2030-08-10T00:00:00.000Z",
        })),
      ]),
    );

    const upcomingRow = await waitFor(() => getRowForSeason(UPCOMING_SEASON_NAME));
    const cancelButton = within(upcomingRow).getByRole("button", { name: "Hủy mùa giải" });
    expect(cancelButton).toHaveProperty("disabled", false);

    fireEvent.click(cancelButton);
    fireEvent.click(await screen.findByRole("button", { name: "Xác nhận hủy" }));

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("POST", `${ADMIN_SEASONS_PATH}/${SEASON_UPCOMING_ID}/cancel`),
    );
  });
});

describe("AdminSeasonsPage — entries and disqualify", () => {
  it("lists entries with email, nickname, status, reason and requires non-empty reason to disqualify", async () => {
    const { send } = renderApp(
      ADMIN_SEASONS_PATH,
      adminRoutes([
        route("GET", `${ADMIN_SEASONS_PATH}/${SEASON_UPCOMING_ID}/entries`, () => ({ entries: SAMPLE_ENTRIES })),
        route("POST", `${ADMIN_SEASONS_PATH}/${SEASON_UPCOMING_ID}/disqualify`, () => ({
          seasonId: SEASON_UPCOMING_ID,
          accountId: ACCOUNT_ACTIVE_ID,
          status: "disqualified",
          disqualifiedReason: "Vi phạm thể lệ đặt lệnh",
          createdAt: SAMPLE_ENTRIES[0]!.createdAt,
        })),
      ]),
    );

    const upcomingRow = await waitFor(() => getRowForSeason(UPCOMING_SEASON_NAME));
    fireEvent.click(within(upcomingRow).getByRole("button", { name: "Thí sinh" }));

    const entriesPanel = await screen.findByRole("region", { name: /Danh sách thí sinh/ });
    expect(await within(entriesPanel).findByText("trader1@example.com")).toBeTruthy();
    expect(within(entriesPanel).getByText("trader_one")).toBeTruthy();
    expect(within(entriesPanel).getByText("trader2@example.com")).toBeTruthy();
    expect(within(entriesPanel).getByText("trader_two")).toBeTruthy();
    expect(within(entriesPanel).getByText("Gian lận tài khoản")).toBeTruthy();

    fireEvent.click(within(entriesPanel).getByRole("button", { name: "Loại thí sinh" }));

    const submitDisqualify = within(entriesPanel).getByRole("button", { name: "Xác nhận loại" });
    expect(submitDisqualify).toHaveProperty("disabled", true);

    const reasonInput = within(entriesPanel).getByLabelText("Lý do loại");
    fireEvent.change(reasonInput, { target: { value: "   " } });
    expect(submitDisqualify).toHaveProperty("disabled", true);

    const form = submitDisqualify.closest("form");
    if (!form) throw new Error("Expected disqualify form");
    fireEvent.submit(form);
    expect(within(entriesPanel).getByRole("alert").textContent).toContain("Vui lòng nhập lý do loại");
    expect(send).not.toHaveBeenCalledWith(
      "POST",
      `${ADMIN_SEASONS_PATH}/${SEASON_UPCOMING_ID}/disqualify`,
      expect.anything(),
    );

    fireEvent.change(reasonInput, { target: { value: "Vi phạm thể lệ đặt lệnh" } });
    expect(submitDisqualify).toHaveProperty("disabled", false);
    fireEvent.click(submitDisqualify);

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("POST", `${ADMIN_SEASONS_PATH}/${SEASON_UPCOMING_ID}/disqualify`, {
        body: { userId: USER_ACTIVE_ID, reason: "Vi phạm thể lệ đặt lệnh" },
      }),
    );
  });
});

describe("season-form — tomorrow default and future start guard (D1, R1)", () => {
  it("defaults startsOn to tomorrow VN and rejects startsOn <= today on both create and edit", () => {
    const fixedNow = new Date("2030-08-05T03:00:00.000Z"); // 2030-08-05 10:00 VN
    const defaults = createDefaultSeasonForm(fixedNow);
    expect(defaults.startsOn).toBe("2030-08-06");
    expect(defaults.endsOn).toBe("2030-09-06");

    const createTodayResult = parseSeasonFormPayload(
      { ...defaults, name: "Mùa Hôm Nay", startsOn: "2030-08-05", endsOn: "2030-09-05" },
      { now: fixedNow },
    );
    expect(createTodayResult.ok).toBe(false);
    if (!createTodayResult.ok) {
      expect(createTodayResult.error).toContain("sau ngày hôm nay");
    }
  });

  it("blocks moving an upcoming season's startsOn to today in the edit form (R1)", async () => {
    const todayVn = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const { send } = renderApp(ADMIN_SEASONS_PATH, adminRoutes());

    const upcomingRow = await waitFor(() => getRowForSeason(UPCOMING_SEASON_NAME));
    fireEvent.click(within(upcomingRow).getByRole("button", { name: "Chỉnh sửa" }));
    fireEvent.change(screen.getByLabelText("Ngày bắt đầu"), { target: { value: todayVn } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu thay đổi" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Ngày bắt đầu phải sau ngày hôm nay (giờ VN).",
    );
    expect(send).not.toHaveBeenCalledWith("PUT", expect.any(String), expect.anything());
  });
});

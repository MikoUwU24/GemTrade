import type { MeSeasonSummary, Season, SeasonStandingsResponse } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME } from "../../auth/test-utils";
import { formatPercentVn, formatSignedPercentVn } from "./use-seasons";

const SEASON_UPCOMING_ID = "10000000-0000-4000-8000-000000000001";
const SEASON_RUNNING_ID = "10000000-0000-4000-8000-000000000002";
const SEASON_FINISHED_ID = "10000000-0000-4000-8000-000000000003";
const ACCOUNT_COMP_ID = "20000000-0000-4000-8000-000000000001";
const ORDER_ID = "30000000-0000-4000-8000-000000000001";
const UPCOMING_NAME = "Mùa Giải Tháng 6";
const TOTAL_SAMPLE_SEASONS = 3;

const UPCOMING_SEASON: Season = {
  id: SEASON_UPCOMING_ID,
  name: UPCOMING_NAME,
  market: "vn",
  startsOn: "2030-06-01",
  endsOn: "2030-06-30",
  accountKind: "base",
  initialCash: 1_000_000_000,
  rules: {},
  status: "upcoming",
  createdAt: "2030-05-01T00:00:00.000Z",
  cancelledAt: null,
};

const RUNNING_SEASON: Season = {
  ...UPCOMING_SEASON,
  id: SEASON_RUNNING_ID,
  name: "Mùa Giải Đang Chạy",
  startsOn: "2030-05-01",
  endsOn: "2030-05-31",
  status: "running",
};

const FINISHED_SEASON: Season = {
  ...UPCOMING_SEASON,
  id: SEASON_FINISHED_ID,
  name: "Mùa Giải Đã Xong",
  startsOn: "2030-04-01",
  endsOn: "2030-04-30",
  status: "finished",
};

const SAMPLE_STANDINGS: SeasonStandingsResponse = {
  seasonId: SEASON_FINISHED_ID,
  asOf: "2030-04-30",
  standings: [
    {
      rank: 1,
      nickname: "top_trader",
      twr: 0.1525,
      maxDrawdown: 0.041,
      fillCount: 12,
      eligible: true,
    },
    {
      rank: null,
      nickname: "new_trader",
      twr: 0.03,
      maxDrawdown: 0.01,
      fillCount: 2,
      eligible: false,
    },
  ],
  me: null,
};

const SAMPLE_TOP_ORDERS = {
  seasonId: SEASON_FINISHED_ID,
  rank: 1,
  orders: [
    {
      id: ORDER_ID,
      symbol: "FPT",
      side: "buy",
      orderType: "LO",
      quantity: 1000,
      filledQuantity: 1000,
      limitPrice: 120_000,
      priceScale: 0,
      status: "filled",
      createdAt: "2030-04-10T02:30:00.000Z",
    },
  ],
};

function baseRoutes(extra: ReturnType<typeof route>[] = []) {
  return [
    ...extra,
    route("GET", "/notifications/unread-count", () => ({ count: 0 })),
    route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
    route("GET", "/auth/me", () => SAMPLE_ME),
    route("GET", "/seasons", () => ({ seasons: [UPCOMING_SEASON, RUNNING_SEASON, FINISHED_SEASON] })),
    route("GET", "/me/seasons", () => ({ entries: [] as MeSeasonSummary[] })),
  ];
}

function emptyStandingsRoute(seasonId: string) {
  return route("GET", `/seasons/${seasonId}/standings`, () => ({
    seasonId,
    asOf: null,
    standings: [],
    me: null,
  }));
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SeasonsPage (/seasons)", () => {
  it("lists seasons with Vietnamese labels and filters by status", async () => {
    renderApp("/seasons", baseRoutes());

    expect(await screen.findByText(UPCOMING_NAME)).toBeTruthy();
    expect(screen.getByText("Mùa Giải Đang Chạy")).toBeTruthy();
    expect(screen.getByText("Mùa Giải Đã Xong")).toBeTruthy();
    expect(screen.getAllByText("1.000.000.000 đ")).toHaveLength(TOTAL_SAMPLE_SEASONS);

    fireEvent.click(screen.getByRole("button", { name: "Sắp diễn ra" }));
    expect(screen.getByText(UPCOMING_NAME)).toBeTruthy();
    expect(screen.queryByText("Mùa Giải Đang Chạy")).toBeNull();
    expect(screen.queryByText("Mùa Giải Đã Xong")).toBeNull();
  });
});

const LSE_SEASON: Season = {
  ...UPCOMING_SEASON,
  id: "10000000-0000-4000-8000-000000000004",
  name: "Giải London",
  market: "lse",
  accountKind: "international",
  initialCash: 10_000_000,
};

describe("Seasons of other markets (BR-199)", () => {
  it("combines the market filter with the status filter and shows the capital in the season currency", async () => {
    renderApp("/seasons", [
      route("GET", "/seasons", () => ({ seasons: [UPCOMING_SEASON, RUNNING_SEASON, LSE_SEASON] })),
      ...baseRoutes(),
    ]);
    const card = (await screen.findByText(LSE_SEASON.name)).closest("article")!;
    expect(within(card).getByText("Anh (LSE)")).toBeTruthy();
    expect(within(card).getByText(/100\.000,00\s£/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Lọc sàn"), { target: { value: "lse" } });
    expect(screen.queryByText(UPCOMING_NAME)).toBeNull();
    expect(screen.getByText(LSE_SEASON.name)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Đang diễn ra" }));
    expect(screen.queryByText(LSE_SEASON.name)).toBeNull();
  });

  it("explains the scope, the excluded lines and the update time on the season page", async () => {
    renderApp(
      `/seasons/${LSE_SEASON.id}`,
      baseRoutes([
        route("GET", `/seasons/${LSE_SEASON.id}`, () => LSE_SEASON),
        emptyStandingsRoute(LSE_SEASON.id),
      ]),
    );
    expect(await screen.findByText(/Chỉ giao dịch mã Anh \(LSE\) bằng GBP.*Europe\/London.*CPG\.L, IHG\.L và MTLN\.L/)).toBeTruthy();
    expect(screen.getByText(/khoảng 00:30 \(giờ VN\)/)).toBeTruthy();
  });
});

const JOINED_ENTRY: MeSeasonSummary = {
  seasonId: SEASON_UPCOMING_ID,
  accountId: ACCOUNT_COMP_ID,
  status: "active",
  disqualifiedReason: null,
  createdAt: "2030-05-15T00:00:00.000Z",
  name: UPCOMING_NAME,
  market: "vn",
  startsOn: UPCOMING_SEASON.startsOn,
  endsOn: UPCOMING_SEASON.endsOn,
  accountKind: UPCOMING_SEASON.accountKind,
  seasonStatus: UPCOMING_SEASON.status,
};

describe("SeasonDetailPage — registration", () => {
  it("shows 'Đăng ký' ONLY when upcoming and not joined, and switches to 'Đã tham gia' after joining", async () => {
    let joined = false;
    const { send } = renderApp(
      `/seasons/${SEASON_UPCOMING_ID}`,
      baseRoutes([
        route("GET", `/seasons/${SEASON_UPCOMING_ID}`, () => UPCOMING_SEASON),
        emptyStandingsRoute(SEASON_UPCOMING_ID),
        route("GET", "/me/seasons", () => ({ entries: joined ? [JOINED_ENTRY] : [] })),
        route("POST", `/seasons/${SEASON_UPCOMING_ID}/entries`, () => {
          joined = true;
          return {
            seasonId: SEASON_UPCOMING_ID,
            accountId: ACCOUNT_COMP_ID,
            status: "active",
            disqualifiedReason: null,
            createdAt: JOINED_ENTRY.createdAt,
          };
        }),
      ]),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Đăng ký" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("POST", `/seasons/${SEASON_UPCOMING_ID}/entries`));
    expect(await screen.findByText("Đã tham gia")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Đăng ký" })).toBeNull();
  });

  it("hides 'Đăng ký' when season is running", async () => {
    renderApp(
      `/seasons/${SEASON_RUNNING_ID}`,
      baseRoutes([
        route("GET", `/seasons/${SEASON_RUNNING_ID}`, () => RUNNING_SEASON),
        emptyStandingsRoute(SEASON_RUNNING_ID),
      ]),
    );

    expect(await screen.findByText("Mùa Giải Đang Chạy")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Đăng ký" })).toBeNull();
  });
});

describe("SeasonDetailPage — guest and unverified access", () => {
  it("hides 'Đăng ký' and shows login link for guests on upcoming season", async () => {
    renderApp(
      `/seasons/${SEASON_UPCOMING_ID}`,
      baseRoutes([
        route("GET", "/auth/me", () => problem("UNAUTHENTICATED")),
        route("GET", `/seasons/${SEASON_UPCOMING_ID}`, () => UPCOMING_SEASON),
        emptyStandingsRoute(SEASON_UPCOMING_ID),
      ]),
    );

    expect(await screen.findByText(UPCOMING_NAME)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Đăng ký" })).toBeNull();
    expect(screen.getByRole("link", { name: "Đăng nhập để đăng ký" })).toBeTruthy();
  });

  it("hides 'Đăng ký' and shows verification notice for unverified users on upcoming season", async () => {
    renderApp(
      `/seasons/${SEASON_UPCOMING_ID}`,
      baseRoutes([
        route("GET", "/auth/me", () => ({ ...SAMPLE_ME, emailVerified: false })),
        route("GET", `/seasons/${SEASON_UPCOMING_ID}`, () => UPCOMING_SEASON),
        emptyStandingsRoute(SEASON_UPCOMING_ID),
      ]),
    );

    expect(await screen.findByText(UPCOMING_NAME)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Đăng ký" })).toBeNull();
    expect(screen.getByText("Hãy xác thực email để đăng ký mùa giải.")).toBeTruthy();
  });
});

describe("SeasonDetailPage — standings and top-10 orders", () => {
  it("renders 'Chưa đủ điều kiện' with BR-93 note for rank === null rows", async () => {
    renderApp(
      `/seasons/${SEASON_FINISHED_ID}`,
      baseRoutes([
        route("GET", `/seasons/${SEASON_FINISHED_ID}`, () => FINISHED_SEASON),
        route("GET", `/seasons/${SEASON_FINISHED_ID}/standings`, () => SAMPLE_STANDINGS),
      ]),
    );

    expect(await screen.findByText("new_trader")).toBeTruthy();
    expect(screen.getByText("Chưa đủ điều kiện")).toBeTruthy();
    expect(screen.getByText(/Cần ít nhất 5 lệnh khớp và 3 mã khác nhau/)).toBeTruthy();
  });

  it("finished season shows button to view top-10 orders and loads GET /seasons/:id/standings/:rank/orders", async () => {
    const { send } = renderApp(
      `/seasons/${SEASON_FINISHED_ID}`,
      baseRoutes([
        route("GET", `/seasons/${SEASON_FINISHED_ID}`, () => FINISHED_SEASON),
        route("GET", `/seasons/${SEASON_FINISHED_ID}/standings`, () => SAMPLE_STANDINGS),
        route("GET", `/seasons/${SEASON_FINISHED_ID}/standings/1/orders`, () => SAMPLE_TOP_ORDERS),
      ]),
    );

    fireEvent.click(await screen.findByRole("button", { name: /Xem lệnh/ }));
    await waitFor(() => {
      expect(send).toHaveBeenCalledWith("GET", `/seasons/${SEASON_FINISHED_ID}/standings/1/orders`);
    });

    const ordersPanel = await screen.findByRole("region", { name: /Lệnh giao dịch hạng 1/ });
    expect(within(ordersPanel).getByText("FPT")).toBeTruthy();
    expect(within(ordersPanel).getByText("120.000")).toBeTruthy();
  });
});

describe("SeasonDetailPage — per-order priceScale and percent formatting (D4, D6)", () => {
  it("formats top-10 order limitPrice using per-order priceScale from the API (13000 with scale 1 -> 1.300,0)", async () => {
    const derivSeason = { ...FINISHED_SEASON, accountKind: "derivatives" as const };
    const derivOrders = {
      ...SAMPLE_TOP_ORDERS,
      orders: [{ ...SAMPLE_TOP_ORDERS.orders[0]!, symbol: "VN30F2506", limitPrice: 13_000, priceScale: 1 }],
    };
    renderApp(
      `/seasons/${SEASON_FINISHED_ID}`,
      baseRoutes([
        route("GET", `/seasons/${SEASON_FINISHED_ID}`, () => derivSeason),
        route("GET", `/seasons/${SEASON_FINISHED_ID}/standings`, () => SAMPLE_STANDINGS),
        route("GET", `/seasons/${SEASON_FINISHED_ID}/standings/1/orders`, () => derivOrders),
      ]),
    );

    fireEvent.click(await screen.findByRole("button", { name: /Xem lệnh/ }));
    const ordersPanel = await screen.findByRole("region", { name: /Lệnh giao dịch hạng 1/ });
    expect(await within(ordersPanel).findByText("VN30F2506")).toBeTruthy();
    expect(within(ordersPanel).getByText("1.300,0")).toBeTruthy();
    expect(within(ordersPanel).queryByText("13.000")).toBeNull();
  });

  it("formats signed and unsigned percentages with vi-VN Intl without '-0,00%' (D6)", () => {
    const tinyNegative = -0.000_01;
    const positiveRatio = 0.1525;
    const negativeRatio = -0.041;
    expect(formatSignedPercentVn(tinyNegative)).toBe("0,00%");
    expect(formatPercentVn(tinyNegative)).toBe("0,00%");
    expect(formatSignedPercentVn(positiveRatio)).toBe("+15,25%");
    expect(formatSignedPercentVn(negativeRatio)).toBe("-4,10%");
    expect(formatPercentVn(positiveRatio)).toBe("15,25%");
  });
});

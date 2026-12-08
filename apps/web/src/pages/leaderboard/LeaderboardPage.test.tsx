import type { LeaderboardResponse } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route } from "../../auth/test-utils";

const BASE_1M: LeaderboardResponse = {
  range: "1m",
  kind: "base",
  asOf: "2030-05-15",
  rows: [{ rank: 1, nickname: "base_1m_winner", twr: 0.125, maxDrawdown: 0.032 }],
};

const BASE_3M: LeaderboardResponse = {
  range: "3m",
  kind: "base",
  asOf: "2030-05-15",
  rows: [{ rank: 1, nickname: "base_3m_winner", twr: 0.284, maxDrawdown: 0.055 }],
};

const DERIV_3M: LeaderboardResponse = {
  range: "3m",
  kind: "derivatives",
  asOf: "2030-05-15",
  rows: [{ rank: 1, nickname: "deriv_3m_winner", twr: 0.41, maxDrawdown: 0.09 }],
};

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("LeaderboardPage (/leaderboard)", () => {
  it("switches between 1m/3m and base/derivatives and renders rows in vi-VN format", async () => {
    const { send } = renderApp("/leaderboard", [
      route("GET", "/auth/me", () => problem("UNAUTHENTICATED")),
      route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
      route("GET", "/leaderboard?range=1m&kind=base", () => BASE_1M),
      route("GET", "/leaderboard?range=3m&kind=base", () => BASE_3M),
      route("GET", "/leaderboard?range=3m&kind=derivatives", () => DERIV_3M),
    ]);

    expect(await screen.findByText("base_1m_winner")).toBeTruthy();
    expect(screen.getByText("+12,50%")).toBeTruthy();
    expect(screen.getByText("3,20%")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "3 tháng" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("GET", "/leaderboard?range=3m&kind=base"));
    expect(await screen.findByText("base_3m_winner")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Phái sinh" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("GET", "/leaderboard?range=3m&kind=derivatives"));
    expect(await screen.findByText("deriv_3m_winner")).toBeTruthy();
    expect(screen.getByText("+41,00%")).toBeTruthy();
  });
});

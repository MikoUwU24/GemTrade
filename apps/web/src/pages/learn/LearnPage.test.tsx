import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route } from "../../auth/test-utils";
import { bpsToPercent, LEARN_RULES } from "./market-rules";

const QUOTES = route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] }));
const PERCENT = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
const percent = (bps: number) => `${PERCENT.format(bpsToPercent(bps))}%`;

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rule = (name: string) => document.querySelector(`[data-rule="${name}"]`)?.textContent;

describe("LearnPage (/learn, F-28)", () => {
  it("has the five anchored sections, each citing its BR ids", async () => {
    renderApp("/learn", [route("GET", "/auth/me", () => problem("UNAUTHENTICATED")), QUOTES]);
    await screen.findByRole("heading", { name: "Giải thích luật giao dịch" });
    for (const id of ["t2", "bien-do", "buoc-gia", "ato-atc", "ky-quy"]) {
      const section = document.getElementById(id);
      expect(section?.tagName).toBe("SECTION");
      expect(section?.textContent).toMatch(/Luật: BR-\d+/);
    }
  });

  it("shows the numbers of the seeded market rules", async () => {
    renderApp("/learn", [route("GET", "/auth/me", () => problem("UNAUTHENTICATED")), QUOTES]);
    await screen.findByRole("heading", { name: "Giải thích luật giao dịch" });
    const { hose, hnx, upcom, futures } = LEARN_RULES;
    expect(rule("settlementDays")).toBe(`T+${String(hose.settlementDays)}`);
    expect(rule("hoseBand")).toBe(percent(hose.bandBps));
    expect(rule("hnxBand")).toBe(percent(hnx.bandBps));
    expect(rule("upcomBand")).toBe(percent(upcom.bandBps));
    expect(rule("initialMargin")).toBe(percent(futures.initialMarginBps));
    expect(rule("marginWarn")).toBe(percent(futures.marginWarnBps));
    expect(rule("marginLiquidate")).toBe(percent(futures.marginLiquidateBps));
    expect([...document.querySelectorAll("[data-tick]")].map((cell) => cell.textContent)).toEqual(
      hose.tickSizes.stock.map((entry) => new Intl.NumberFormat("vi-VN").format(entry.tick)),
    );
    expect(rule("hoseBand")).toBe("7%");
  });
});

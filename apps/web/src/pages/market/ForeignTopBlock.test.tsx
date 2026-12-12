import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { route } from "../../auth/test-utils";
import { renderWithApi } from "../symbol/tabs/test-render";
import { ForeignTopBlock, sourceLabel } from "./ForeignTopBlock";

const FLOW = { ts: 1, buyVolume: 0, buyValue: 0, sellVolume: 0, sellValue: 0, netVolume: 0, roomRemaining: null };

afterEach(cleanup);

describe("ForeignTopBlock (F-23)", () => {
  it("labels intraday as trong phiên and daily as phiên dd/MM", () => {
    expect(sourceLabel({ source: "intraday", asOf: "2030-03-08" })).toBe("trong phiên");
    expect(sourceLabel({ source: "daily", asOf: "2030-03-07" })).toBe("phiên 07/03");
  });

  it("lists net buyers and net sellers with compact values", async () => {
    renderWithApi(<ForeignTopBlock />, [
      route("GET", "/market/foreign/top?limit=10", () => ({
        asOf: "2030-03-07",
        source: "daily",
        buy: [{ ...FLOW, symbol: "FPT", netValue: 108_930_034_550 }],
        sell: [{ ...FLOW, symbol: "VNM", netValue: -72_616_176_350 }],
      })),
    ]);
    expect(await screen.findByText("(phiên 07/03)")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Mua ròng" })).getByText("108,9 tỷ")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Bán ròng" })).getByText("-72,6 tỷ")).toBeTruthy();
  });
});

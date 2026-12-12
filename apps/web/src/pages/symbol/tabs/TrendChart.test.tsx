import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TrendChart } from "./TrendChart";

afterEach(cleanup);

const REVENUE = 10_000_000_000;
const PROFIT = 2_000_000_000;
const LOSS = -PROFIT;

function profitBars(): SVGRectElement[] {
  return [...document.querySelectorAll<SVGRectElement>('rect[data-series="profit"]')];
}

describe("TrendChart (F-25)", () => {
  it("draws a loss as a bar below the zero line, as tall as the same profit", () => {
    render(
      <TrendChart
        points={[
          { label: "2024", revenue: REVENUE, netProfit: PROFIT },
          { label: "2025", revenue: REVENUE, netProfit: LOSS },
        ]}
      />,
    );
    const [gain, loss] = profitBars();
    const zero = Number(document.querySelector('line[data-zero]')?.getAttribute("y1"));
    expect(Number(gain?.getAttribute("height"))).toBeGreaterThan(0);
    expect(loss?.getAttribute("height")).toBe(gain?.getAttribute("height"));
    expect(Number(gain?.getAttribute("y")) + Number(gain?.getAttribute("height"))).toBeCloseTo(zero);
    expect(Number(loss?.getAttribute("y"))).toBeCloseTo(zero);
    expect(loss?.getAttribute("class")).toContain("fill-down");
  });
});

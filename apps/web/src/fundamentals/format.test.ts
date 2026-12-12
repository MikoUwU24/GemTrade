import { describe, expect, it } from "vitest";

import { formatBillions, formatIsoDate, formatPercent, periodLabel } from "./format";

describe("fundamentals formatting (F-25)", () => {
  it("shows VND in billions with one decimal, vi-VN", () => {
    expect(formatBillions(Number("1234500000000"))).toBe("1.234,5");
    expect(formatBillions(Number("-50000000"))).toBe("-0,1");
    expect(formatBillions(null)).toBe("—");
  });

  it("formats fractions, periods and dates", () => {
    expect(formatPercent(Number("0.153"))).toBe("15,3%");
    expect(periodLabel({ fiscalYear: 2025, fiscalQuarter: 0 })).toBe("2025");
    expect(periodLabel({ fiscalYear: 2025, fiscalQuarter: 4 })).toBe("Q4/2025");
    expect(formatIsoDate("2026-01-20")).toBe("20/01/2026");
  });
});

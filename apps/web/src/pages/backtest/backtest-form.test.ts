import { describe, expect, it } from "vitest";
import { createDefaultClause } from "../alerts/alert-form";
import {
  BacktestFormValidationError,
  buildBacktestSpec,
  createDefaultBacktestForm,
  formatTwr,
  type BacktestFormValues,
} from "./backtest-form";

const CASH_1B = 1_000_000_000;
const TAKE_PROFIT_FRACTION = 0.155;
const STOP_LOSS_FRACTION = 0.075;
const POSITION_NAV_FRACTION = 0.105;
const MAX_HOLD_DAYS = 20;
const MAX_POSITIONS = 5;
const PRICE_44500 = 44_500;
const POSITIVE_TWR = 0.1234;
const NEGATIVE_TWR = -0.05;
const SCREEN_ID = "44444444-4444-4444-8444-444444444444";
const WATCHLIST_ID = "55555555-5555-4555-8555-555555555555";

function makeValidForm(overrides: Partial<BacktestFormValues> = {}): BacktestFormValues {
  const base = createDefaultBacktestForm(new Date("2026-06-01T00:00:00Z"));
  const clause = createDefaultClause();
  return {
    ...base,
    universeKind: "symbol",
    symbol: "fpt",
    from: "2024-01-01",
    to: "2025-12-31",
    entry: [
      {
        ...clause,
        right: { ...clause.right, kind: "const", constText: "44.500" },
      },
    ],
    ...overrides,
  };
}

describe("buildBacktestSpec", () => {
  it("parses vi-VN numbers (1.000.000.000, 10,5, 15,5, 7,5) into a valid BacktestSpec", () => {
    const form = makeValidForm({
      initialCashText: "1.000.000.000",
      positionPctNavText: "10,5",
      takeProfitPctText: "15,5",
      stopLossPctText: "7,5",
      maxHoldDaysText: "20",
      maxPositionsText: "5",
      benchmark: "VN30",
    });

    const spec = buildBacktestSpec(form);

    expect(spec.universe).toEqual({ kind: "symbol", symbol: "FPT" });
    expect(spec.timeframe).toBe("1D");
    expect(spec.from).toBe("2024-01-01");
    expect(spec.to).toBe("2025-12-31");
    expect(spec.initialCash).toBe(CASH_1B);
    expect(spec.positionPctNav).toBeCloseTo(POSITION_NAV_FRACTION);
    expect(spec.takeProfitPct).toBeCloseTo(TAKE_PROFIT_FRACTION);
    expect(spec.stopLossPct).toBeCloseTo(STOP_LOSS_FRACTION);
    expect(spec.maxHoldDays).toBe(MAX_HOLD_DAYS);
    expect(spec.maxPositions).toBe(MAX_POSITIONS);
    expect(spec.benchmark).toBe("VN30");
    expect(spec.entry[0]?.right).toEqual({ kind: "const", value: PRICE_44500 });
    expect(spec.exit).toEqual([]);
  });

  it("builds watchlist and saved screen universes", () => {
    const watchlistSpec = buildBacktestSpec(
      makeValidForm({ universeKind: "watchlist", watchlistId: WATCHLIST_ID }),
    );
    expect(watchlistSpec.universe).toEqual({ kind: "watchlist", watchlistId: WATCHLIST_ID });

    const screenSpec = buildBacktestSpec(
      makeValidForm({ universeKind: "screen", screenId: SCREEN_ID }),
    );
    expect(screenSpec.universe).toEqual({ kind: "screen", screenId: SCREEN_ID });
  });
});

describe("buildBacktestSpec — validation errors", () => {
  it("rejects a date range exceeding 10 years (11 years) with BacktestFormValidationError", () => {
    const form = makeValidForm({
      from: "2015-01-01",
      to: "2026-01-01",
    });

    let caught: unknown;
    try {
      buildBacktestSpec(form);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BacktestFormValidationError);
    expect((caught as BacktestFormValidationError).errors.join(" ")).toContain("10 năm");
  });

  it("rejects invalid date ordering where from >= to", () => {
    const form = makeValidForm({ from: "2025-05-01", to: "2025-05-01" });

    expect(() => buildBacktestSpec(form)).toThrow(BacktestFormValidationError);
  });

  it("rejects empty symbol when universeKind is symbol", () => {
    const form = makeValidForm({ universeKind: "symbol", symbol: "   " });

    expect(() => buildBacktestSpec(form)).toThrow(BacktestFormValidationError);
  });
});

describe("formatTwr", () => {
  it("formats positive, negative, and null TWR values in vi-VN style", () => {
    expect(formatTwr(POSITIVE_TWR)).toBe("+12,34%");
    expect(formatTwr(NEGATIVE_TWR)).toBe("-5,00%");
    expect(formatTwr(null)).toBe("—");
    expect(formatTwr(undefined)).toBe("—");
  });
});

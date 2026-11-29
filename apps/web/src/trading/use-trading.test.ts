import type { TradingInfo } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { tradingInfoRefetchInterval } from "./use-trading";

const ONE_MINUTE_MS = 60_000;

function queryWithPhase(phase: TradingInfo["phase"] | undefined) {
  return { state: { data: phase === undefined ? undefined : ({ phase } as TradingInfo) } };
}

describe("tradingInfoRefetchInterval", () => {
  it.each(["CLOSED", "BREAK"] as const)(
    "re-polls a %s phase, which the HOSE-only session frames may never move (VN30F opens at 08:45)",
    (phase) => {
      expect(tradingInfoRefetchInterval(queryWithPhase(phase))).toBe(ONE_MINUTE_MS);
    },
  );

  it.each(["ATO", "CONT", "ATC"] as const)("does not poll an open %s phase", (phase) => {
    expect(tradingInfoRefetchInterval(queryWithPhase(phase))).toBe(false);
  });

  it("does not poll before the first load", () => {
    expect(tradingInfoRefetchInterval(queryWithPhase(undefined))).toBe(false);
  });
});

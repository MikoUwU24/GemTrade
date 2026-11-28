import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";
import { describe, expect, it } from "vitest";

import { SettlementTrigger } from "./settlement.js";

const silentLog = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };
const D0 = new Date("2026-11-23T03:00:00.000Z");
const D1 = new Date("2026-11-24T03:00:00.000Z");

describe("SettlementTrigger coalescing (review I7)", () => {
  it("a date change arriving while a run is in flight runs again for the new date before resolving", async () => {
    const ranFor: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const firstRunGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const trigger = new SettlementTrigger({
      db: {} as Kysely<DB>,
      log: silentLog,
      run: async (_db, input) => {
        ranFor.push(input.tradingDate);
        if (ranFor.length === 1) await firstRunGate;
        return { accountsChecked: 0, journalsPosted: 0 };
      },
    });

    const first = trigger.onMarketTime(D0);
    const second = trigger.onMarketTime(D1);
    releaseFirst();
    await second;
    expect(ranFor).toEqual(["2026-11-23", "2026-11-24"]);
    await first;
    await trigger.onMarketTime(D1);
    expect(ranFor).toEqual(["2026-11-23", "2026-11-24"]);
  });
});

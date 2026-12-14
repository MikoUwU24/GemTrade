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

  it("uses America/New_York trading date and market='us' when configured for US settlement", async () => {
    const calls: { tradingDate: string; market?: string }[] = [];
    const trigger = new SettlementTrigger({
      db: {} as Kysely<DB>,
      log: silentLog,
      market: "us",
      run: async (_db, input) => {
        calls.push({ tradingDate: input.tradingDate, ...(input.market === undefined ? {} : { market: input.market }) });
        return { accountsChecked: 0, journalsPosted: 0 };
      },
    });

    // 2026-11-23T19:35Z is 14:35 EST (Mon 2026-11-23 in NY) even though it is Tue 2026-11-24 02:35 in VN!
    await trigger.onMarketTime(new Date("2026-11-23T19:35:00.000Z"));
    await trigger.onMarketTime(new Date("2026-11-24T04:59:00.000Z")); // 23:59 EST, still 2026-11-23
    await trigger.onMarketTime(new Date("2026-11-24T05:00:00.000Z")); // 00:00 EST, now 2026-11-24
    expect(calls).toEqual([
      { tradingDate: "2026-11-23", market: "us" },
      { tradingDate: "2026-11-24", market: "us" },
    ]);
  });
});

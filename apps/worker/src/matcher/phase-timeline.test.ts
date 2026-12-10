import type { SessionPhase } from "@gemtrade/contracts";
import type { Redis } from "ioredis";
import { describe, expect, it, vi } from "vitest";

import { isContinuousBar, PhaseTimeline, seedPhaseTimeline } from "./phase-timeline.js";

const TRADING_DATE = "2030-03-04";
const MID_MINUTE_OFFSET_MS = 400;
const RESENDS = 20;

function vn(time: string): number {
  return Date.parse(`${TRADING_DATE}T${time}:00+07:00`);
}

const SESSION_DAY: readonly (readonly [string, SessionPhase])[] = [
  ["09:00", "ATO"],
  ["09:15", "CONT"],
  ["11:30", "BREAK"],
  ["13:00", "CONT"],
  ["14:30", "ATC"],
  ["14:45", "CLOSED"],
];

function hoseDay(): PhaseTimeline {
  const timeline = new PhaseTimeline();
  for (const [time, phase] of SESSION_DAY) timeline.record({ market: "HOSE", phase, ts: vn(time) });
  return timeline;
}

function continuous(timeline: PhaseTimeline, time: string, market = "HOSE"): boolean {
  return isContinuousBar({ timeline, market, barStartMs: vn(time), tradingDate: TRADING_DATE });
}

describe("isContinuousBar (BR-136, RF2)", () => {
  it.each([
    { time: "09:14", expected: false, why: "ATO phase" },
    { time: "09:15", expected: false, why: "HOSE ATO auction bar" },
    { time: "09:16", expected: true, why: "first CONT bar after the auction" },
    { time: "11:30", expected: false, why: "BREAK" },
    { time: "12:59", expected: false, why: "still BREAK" },
    { time: "13:00", expected: true, why: "afternoon CONT" },
    { time: "14:29", expected: true, why: "last CONT bar" },
    { time: "14:30", expected: false, why: "ATC" },
    { time: "14:45", expected: false, why: "CLOSED" },
  ])("HOSE bar $time VN is continuous=$expected ($why)", ({ time, expected }) => {
    expect(continuous(hoseDay(), time)).toBe(expected);
  });

  it("returns false when no market has a recorded phase", () => {
    expect(continuous(new PhaseTimeline(), "10:00", "HNX")).toBe(false);
  });

  it("falls back to the HOSE phase for HNX when HNX has no events (replay publishes HOSE only)", () => {
    expect(continuous(hoseDay(), "10:00", "HNX")).toBe(true);
    expect(continuous(hoseDay(), "11:35", "UPCOM")).toBe(false);
  });

  it("ignores a re-sent identical phase so it cannot push real transitions out", () => {
    const timeline = hoseDay();
    for (let resend = 0; resend < RESENDS; resend += 1) timeline.record({ market: "HOSE", phase: "CLOSED", ts: vn("14:50") });
    expect(continuous(timeline, "09:16")).toBe(true);
  });

  it("judges a 14:29 bar processed after the ATC event by its own start time: still continuous", () => {
    const timeline = hoseDay();
    timeline.record({ market: "HOSE", phase: "ATC", ts: vn("14:30") });
    expect(continuous(timeline, "14:29")).toBe(true);
  });

  it("treats the HNX 09:15 bar as continuous (no ATO auction outside HOSE)", () => {
    const timeline = new PhaseTimeline();
    timeline.record({ market: "HNX", phase: "CONT", ts: vn("09:00") });
    expect(continuous(timeline, "09:15", "HNX")).toBe(true);
  });

  it("applies a transition stamped mid-minute to that whole minute's bar", () => {
    const timeline = new PhaseTimeline();
    timeline.record({ market: "HOSE", phase: "CONT", ts: vn("13:00") + MID_MINUTE_OFFSET_MS });
    expect(continuous(timeline, "13:00")).toBe(true);
  });

  it("keeps out-of-order events sorted by time", () => {
    const timeline = new PhaseTimeline();
    timeline.record({ market: "HOSE", phase: "BREAK", ts: vn("11:30") });
    timeline.record({ market: "HOSE", phase: "CONT", ts: vn("09:15") });
    expect(continuous(timeline, "10:00")).toBe(true);
    expect(continuous(timeline, "11:31")).toBe(false);
  });
});

describe("seedPhaseTimeline", () => {
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  function redisWith(fields: Record<string, string>): Redis {
    return { hget: vi.fn(async (_key: string, field: string) => fields[field] ?? null) } as unknown as Redis;
  }

  it("seeds a market from the sys:state {phase, ts} snapshot", async () => {
    const timeline = new PhaseTimeline();
    const redis = redisWith({ "phase:HOSE": JSON.stringify({ phase: "CONT", ts: vn("09:15") }) });
    await seedPhaseTimeline({ redis, log }, { timeline, markets: ["HOSE"], tradingDate: TRADING_DATE });
    expect(timeline.phaseAt("HOSE", vn("10:00"))).toBe("CONT");
  });

  it("skips an invalid snapshot with a warn log and leaves the phase unknown", async () => {
    const timeline = new PhaseTimeline();
    const redis = redisWith({ "phase:HOSE": JSON.stringify({ phase: "LUNCH", ts: 1 }) });
    await seedPhaseTimeline({ redis, log }, { timeline, markets: ["HOSE"], tradingDate: TRADING_DATE });
    expect(timeline.phaseAt("HOSE", vn("10:00"))).toBeNull();
    expect(log.warn).toHaveBeenCalled();
  });

  it("ignores a snapshot from another trading date (e.g. left by a crashed replay)", async () => {
    const timeline = new PhaseTimeline();
    const redis = redisWith({ "phase:HOSE": JSON.stringify({ phase: "CONT", ts: Date.parse("2030-03-01T10:00:00+07:00") }) });
    await seedPhaseTimeline({ redis, log }, { timeline, markets: ["HOSE"], tradingDate: TRADING_DATE });
    expect(timeline.phaseAt("HOSE", vn("10:00"))).toBeNull();
  });

  it("seeds a replay snapshot whatever the wall-clock date (replay matcher restart)", async () => {
    const timeline = new PhaseTimeline();
    const redis = redisWith({ "phase:HOSE": JSON.stringify({ phase: "CONT", ts: vn("09:15") }) });
    await seedPhaseTimeline({ redis, log }, { timeline, markets: ["HOSE"], tradingDate: null });
    expect(timeline.phaseAt("HOSE", vn("10:00"))).toBe("CONT");
  });

  it("does not override a live event already recorded", async () => {
    const timeline = new PhaseTimeline();
    timeline.record({ market: "HOSE", phase: "BREAK", ts: vn("11:30") });
    const redis = redisWith({ "phase:HOSE": JSON.stringify({ phase: "CONT", ts: vn("09:15") }) });
    await seedPhaseTimeline({ redis, log }, { timeline, markets: ["HOSE"], tradingDate: TRADING_DATE });
    expect(timeline.phaseAt("HOSE", vn("10:00"))).toBeNull();
  });
});

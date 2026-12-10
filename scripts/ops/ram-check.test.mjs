import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BUDGET_BYTES, parseDockerStatsLine, parseMemoryUsage, summarizeSamples } from "./ram-check.mjs";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

describe("ram-check parsing (ADR-20)", () => {
  it("reads docker's binary units, including fractions", () => {
    assert.equal(parseMemoryUsage("1.5GiB / 7.6GiB"), 1.5 * GIB);
    assert.equal(parseMemoryUsage("512MiB / 7.6GiB"), 512 * MIB);
    assert.equal(parseMemoryUsage("820KiB / 7.6GiB"), 820 * 1024);
    assert.equal(parseMemoryUsage("0B / 0B"), 0);
  });

  it("rejects a usage it cannot read instead of counting it as zero", () => {
    assert.throws(() => parseMemoryUsage("n/a"), /Unreadable docker memory usage "n\/a"/);
  });

  it("parses a `docker stats --format {{json .}}` line into name and bytes", () => {
    const line = JSON.stringify({ Name: "gemtrade-postgres-1", MemUsage: "1.5GiB / 7.6GiB", CPUPerc: "3.1%" });
    assert.deepEqual(parseDockerStatsLine(line), { name: "gemtrade-postgres-1", bytes: 1.5 * GIB });
  });
});

describe("ram-check summary against the 8 GiB budget", () => {
  it("keeps each service's maximum and the largest per-sample total", () => {
    const samples = [
      [{ name: "postgres", bytes: 1 * GIB }, { name: "api", bytes: 200 * MIB }],
      [{ name: "postgres", bytes: 1.5 * GIB }, { name: "api", bytes: 100 * MIB }],
    ];

    const summary = summarizeSamples(samples);

    assert.deepEqual(summary.maxByService, new Map([["postgres", 1.5 * GIB], ["api", 200 * MIB]]));
    assert.equal(summary.peakTotal, 1.5 * GIB + 100 * MIB);
    assert.equal(summary.overBudget, false);
  });

  it("flags a peak above 8 GiB, not one equal to it", () => {
    assert.equal(BUDGET_BYTES, 8 * GIB);
    assert.equal(summarizeSamples([[{ name: "a", bytes: 8 * GIB }]]).overBudget, false);
    assert.equal(summarizeSamples([[{ name: "a", bytes: 8 * GIB + 1 }]]).overBudget, true);
  });
});

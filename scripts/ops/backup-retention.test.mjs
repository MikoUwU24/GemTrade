import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { planBackupRetention, pruneBackupFiles } from "./backup-retention.mjs";

const MILLISECONDS_PER_DAY = 86_400_000;

function formatUtcDate(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function generateDailyFilenames({ prefix = "gemtrade", endDateUtc, days }) {
  const endTimestamp = Date.parse(`${endDateUtc}T00:00:00Z`);
  const filenames = [];
  for (let offset = 0; offset < days; offset += 1) {
    const current = new Date(endTimestamp - offset * MILLISECONDS_PER_DAY);
    filenames.push(`${prefix}_${formatUtcDate(current)}_020000.dump`);
  }
  return filenames;
}

describe("planBackupRetention", () => {
  it("keeps 7 most recent daily backups and 4 most recent Sunday weekly backups across 45 days", () => {
    // 2026-12-09 is a Wednesday; Sundays in range: Dec 06, Nov 29, Nov 22, Nov 15, Nov 08, Nov 01, Oct 25
    const filenames = generateDailyFilenames({ endDateUtc: "2026-12-09", days: 45 });
    const { keep, remove } = planBackupRetention(filenames);

    const expectedKeep = [
      // 7 most recent daily (Dec 09 .. Dec 03, includes Sunday Dec 06)
      "gemtrade_2026-12-09_020000.dump",
      "gemtrade_2026-12-08_020000.dump",
      "gemtrade_2026-12-07_020000.dump",
      "gemtrade_2026-12-06_020000.dump",
      "gemtrade_2026-12-05_020000.dump",
      "gemtrade_2026-12-04_020000.dump",
      "gemtrade_2026-12-03_020000.dump",
      // Remaining 3 of the 4 most recent Sundays (Nov 29, Nov 22, Nov 15)
      "gemtrade_2026-11-29_020000.dump",
      "gemtrade_2026-11-22_020000.dump",
      "gemtrade_2026-11-15_020000.dump",
    ];

    assert.deepEqual(new Set(keep), new Set(expectedKeep));
    assert.equal(keep.length, 10);
    assert.equal(remove.length, 35);

    // 5th and 6th older Sundays must be removed
    assert.ok(remove.includes("gemtrade_2026-11-08_020000.dump"));
    assert.ok(remove.includes("gemtrade_2026-11-01_020000.dump"));
    // Older non-Sundays must be removed
    assert.ok(remove.includes("gemtrade_2026-12-02_020000.dump"));
    assert.ok(remove.includes("gemtrade_2026-10-26_020000.dump"));
  });

  it("keeps 11 files when the 7 most recent daily backups contain no Sunday", () => {
    const filenames = generateDailyFilenames({ endDateUtc: "2026-12-09", days: 42 }).filter(
      (name) => !name.includes("2026-12-06"),
    );
    // Dec 09..Dec 02 (skipping Dec 06) gives 7 daily backups with no Sunday; 4 prior Sundays are Nov 29, Nov 22, Nov 15, Nov 08
    const { keep, remove } = planBackupRetention(filenames);

    assert.equal(keep.length, 11);
    assert.ok(keep.includes("gemtrade_2026-12-02_020000.dump"));
    assert.ok(keep.includes("gemtrade_2026-11-08_020000.dump"));
    assert.ok(remove.includes("gemtrade_2026-11-01_020000.dump"));
  });

  it("keeps only the latest backup per day when multiple backups share a date", () => {
    const filenames = [
      ...generateDailyFilenames({ endDateUtc: "2026-12-09", days: 14 }),
      "gemtrade_2026-12-09_140000.dump",
      "gemtrade_2026-12-09_090000.dump",
      "gemtrade_2026-11-29_235500.dump",
    ];
    const { keep, remove } = planBackupRetention(filenames);

    assert.ok(keep.includes("gemtrade_2026-12-09_140000.dump"));
    assert.ok(remove.includes("gemtrade_2026-12-09_090000.dump"));
    assert.ok(remove.includes("gemtrade_2026-12-09_020000.dump"));
    // 7 distinct daily days still preserved back to Dec 03
    assert.ok(keep.includes("gemtrade_2026-12-03_020000.dump"));
    // Older Sunday keeps its latest intra-day dump
    assert.ok(keep.includes("gemtrade_2026-11-29_235500.dump"));
    assert.ok(remove.includes("gemtrade_2026-11-29_020000.dump"));
  });

  it("handles database names containing underscores and optional prefix filtering", () => {
    const testDumps = generateDailyFilenames({
      prefix: "gemtrade_test",
      endDateUtc: "2026-12-09",
      days: 11,
    });
    const productionDumps = generateDailyFilenames({
      prefix: "gemtrade",
      endDateUtc: "2026-12-09",
      days: 11,
    });

    const testOnly = planBackupRetention(testDumps);
    assert.equal(testOnly.keep.length, 8); // 7 daily + Nov 29 Sunday
    assert.equal(testOnly.remove.length, 3);

    const scoped = planBackupRetention([...testDumps, ...productionDumps], { prefix: "gemtrade_test" });
    assert.equal(scoped.remove.length, 3);
    for (const productionDump of productionDumps) {
      assert.ok(scoped.keep.includes(productionDump));
    }
  });

  it("produces deterministic output regardless of input order and never mutates input", () => {
    const filenames = generateDailyFilenames({ endDateUtc: "2026-12-09", days: 40 });
    const reversed = [...filenames].reverse();
    const snapshot = [...reversed];

    const forwardResult = planBackupRetention(filenames);
    const reverseResult = planBackupRetention(reversed);

    assert.deepEqual(reversed, snapshot);
    assert.deepEqual(forwardResult, reverseResult);
  });

  it("handles empty inputs, fewer than 7 backups, and preserves unrecognized filenames", () => {
    assert.deepEqual(planBackupRetention([]), { keep: [], remove: [] });

    const few = [
      "gemtrade_2026-12-09_020000.dump",
      "gemtrade_2026-12-08_020000.dump",
      ".gitkeep",
      "gemtrade_2026-02-30_020000.dump",
    ];
    const result = planBackupRetention(few);
    assert.deepEqual(new Set(result.keep), new Set(few));
    assert.deepEqual(result.remove, []);
  });
});

describe("pruneBackupFiles", () => {
  it("deletes expired .dump files along with their .dump.counts sidecars while keeping active sidecars (E4)", () => {
    const directory = mkdtempSync(join(tmpdir(), "gemtrade-retention-"));
    try {
      const keptDump = "gemtrade_2026-12-09_020000.dump";
      const keptCounts = `${keptDump}.counts`;
      const expiredDump = "gemtrade_2026-10-01_020000.dump";
      const expiredCounts = `${expiredDump}.counts`;
      const expiredWithoutSidecar = "gemtrade_2026-09-01_020000.dump";

      for (const file of [keptDump, keptCounts, expiredDump, expiredCounts, expiredWithoutSidecar]) {
        writeFileSync(join(directory, file), "fixture");
      }

      pruneBackupFiles(directory, [expiredDump, expiredWithoutSidecar], { dryRun: false });

      assert.equal(existsSync(join(directory, keptDump)), true);
      assert.equal(existsSync(join(directory, keptCounts)), true);
      assert.equal(existsSync(join(directory, expiredDump)), false);
      assert.equal(existsSync(join(directory, expiredCounts)), false);
      assert.equal(existsSync(join(directory, expiredWithoutSidecar)), false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

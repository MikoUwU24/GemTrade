import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { collectIssueKeys, compareWithBaseline } from "./knip-baseline.mjs";
import { pnpmCommand } from "./pnpm-command.mjs";

const BASELINE_PATH = resolve(process.cwd(), "knip-baseline.json");
const UPDATE_MODE = process.argv.includes("--update");
const MAX_BUFFER = 32 * 1024 * 1024;

function runKnipJson() {
  try {
    const [file, args] = pnpmCommand(["exec", "knip", "--reporter", "json"]);
    return execFileSync(file, args, {
      encoding: "utf8",
      maxBuffer: MAX_BUFFER,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    if (error && typeof error === "object" && "stdout" in error && typeof error.stdout === "string" && error.stdout.trim()) {
      return error.stdout;
    }
    throw error;
  }
}

const raw = runKnipJson();
const parsed = JSON.parse(raw);
const keys = collectIssueKeys(parsed);

if (UPDATE_MODE) {
  writeFileSync(BASELINE_PATH, `${JSON.stringify(keys, null, 2)}\n`, "utf8");
  console.log(`knip: wrote ${keys.length} baseline entries to knip-baseline.json`);
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
const { added, stale } = compareWithBaseline({ keys, baseline });
for (const key of added) console.error(`knip: new issue (not in knip-baseline.json): ${key}`);
for (const key of stale) console.error(`knip: stale baseline entry (fixed; remove it with pnpm knip:baseline): ${key}`);
if (added.length > 0 || stale.length > 0) process.exit(1);
console.log(`knip: 0 new issues, 0 stale entries (${keys.length} baseline)`);

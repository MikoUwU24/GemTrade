import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const BASELINE_PATH = resolve(process.cwd(), "knip-baseline.json");
const UPDATE_MODE = process.argv.includes("--update");
const MAX_BUFFER = 32 * 1024 * 1024;

function runKnipJson() {
  try {
    return execFileSync("pnpm", ["exec", "knip", "--reporter", "json"], {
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

function collectIssueKeys(report) {
  const keys = new Set();
  const issues = Array.isArray(report.issues) ? report.issues : [];
  for (const fileIssue of issues) {
    const file = fileIssue.file ?? "";
    for (const fileReference of fileIssue.files ?? []) {
      keys.add(`files|${file}|${fileReference}`);
    }
    for (const category of ["dependencies", "devDependencies", "optionalPeerDependencies", "unlisted", "binaries", "unresolved", "exports", "types", "enumMembers", "duplicates"]) {
      const items = fileIssue[category];
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const symbol = typeof item === "string" ? item : item.name ?? JSON.stringify(item);
        keys.add(`${category}|${file}|${symbol}`);
      }
    }
  }
  return [...keys].toSorted();
}

const raw = runKnipJson();
const parsed = JSON.parse(raw);
const keys = collectIssueKeys(parsed);

if (UPDATE_MODE) {
  writeFileSync(BASELINE_PATH, `${JSON.stringify(keys, null, 2)}\n`, "utf8");
  console.log(`knip: wrote ${keys.length} baseline entries to knip-baseline.json`);
  process.exit(0);
}

const baseline = new Set(JSON.parse(readFileSync(BASELINE_PATH, "utf8")));
const added = keys.filter((key) => !baseline.has(key));
if (added.length > 0) {
  console.error(`knip: ${added.length} new issue(s) (not in knip-baseline.json):`);
  for (const key of added) {
    console.error(`  ${key}`);
  }
  process.exit(1);
}
console.log(`knip: 0 new issues (${keys.length} baseline)`);

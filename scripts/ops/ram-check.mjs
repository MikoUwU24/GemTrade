import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

/** ADR-20: the whole stack must fit the 8 GB VPS. */
export const BUDGET_BYTES = 8 * 1024 ** 3;

const UNIT_BYTES = new Map([
  ["B", 1],
  ["KiB", 1024],
  ["MiB", 1024 ** 2],
  ["GiB", 1024 ** 3],
  ["kB", 1000],
  ["MB", 1000 ** 2],
  ["GB", 1000 ** 3],
]);
const USAGE_PATTERN = /^\s*([\d.]+)\s*([KMG]?i?B|kB)\b/;
const DEFAULT_MINUTES = 10;
const DEFAULT_INTERVAL_SECONDS = 10;
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const KIB = 1024;
const PROJECT_PREFIX = "gemtrade-";

/** Bytes in use from docker's `MemUsage` column, e.g. "1.5GiB / 7.6GiB". */
export function parseMemoryUsage(memUsage) {
  const match = USAGE_PATTERN.exec(memUsage);
  const factor = match ? UNIT_BYTES.get(match[2]) : undefined;
  if (!match || factor === undefined) throw new Error(`Unreadable docker memory usage "${memUsage}"`);
  return Math.round(Number(match[1]) * factor);
}

export function parseDockerStatsLine(line) {
  const stats = JSON.parse(line);
  return { name: stats.Name, bytes: parseMemoryUsage(stats.MemUsage) };
}

/** Per-service maximum and the largest total of any single sample (services peak at different times). */
export function summarizeSamples(samples) {
  const maxByService = new Map();
  let peakTotal = 0;
  for (const sample of samples) {
    let total = 0;
    for (const { name, bytes } of sample) {
      total += bytes;
      maxByService.set(name, Math.max(maxByService.get(name) ?? 0, bytes));
    }
    peakTotal = Math.max(peakTotal, total);
  }
  return { maxByService, peakTotal, overBudget: peakTotal > BUDGET_BYTES };
}

function sampleContainers() {
  const output = execFileSync("docker", ["stats", "--no-stream", "--format", "{{json .}}"], { encoding: "utf8" });
  return output
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map(parseDockerStatsLine)
    .filter(({ name }) => name.startsWith(PROJECT_PREFIX));
}

/** Resident memory of a host process: tasklist on Windows, /proc elsewhere. */
function processRssBytes(pid) {
  if (process.platform === "win32") {
    const csv = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" });
    const kib = /"([\d.,\s]+) K"/.exec(csv)?.[1]?.replaceAll(/[.,\s]/g, "");
    if (kib === undefined) throw new Error(`Process ${pid} is not running`);
    return Number(kib) * KIB;
  }
  const rss = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
  if (rss === undefined) throw new Error(`Process ${pid} has no VmRSS`);
  return Number(rss) * KIB;
}

function parseArguments(argv) {
  const options = { minutes: DEFAULT_MINUTES, intervalSeconds: DEFAULT_INTERVAL_SECONDS, processes: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === "--minutes") options.minutes = Number(value);
    else if (flag === "--interval-seconds") options.intervalSeconds = Number(value);
    else if (flag === "--process") {
      const [name, pid] = String(value).split("=");
      options.processes.push({ name, pid });
    } else continue;
    index += 1;
  }
  return options;
}

function formatGib(bytes) {
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

async function runCli(argv) {
  const { minutes, intervalSeconds, processes } = parseArguments(argv);
  const deadline = Date.now() + minutes * SECONDS_PER_MINUTE * MS_PER_SECOND;
  const samples = [];
  while (samples.length === 0 || Date.now() < deadline) {
    const hosts = processes.map(({ name, pid }) => ({ name: `host:${name}`, bytes: processRssBytes(pid) }));
    samples.push([...sampleContainers(), ...hosts]);
    if (Date.now() >= deadline) break;
    await delay(intervalSeconds * MS_PER_SECOND);
  }
  const { maxByService, peakTotal, overBudget } = summarizeSamples(samples);
  const rows = [...maxByService].toSorted((left, right) => right[1] - left[1]);
  console.log(`ram-check: ${samples.length} samples over ${minutes} min`);
  for (const [name, bytes] of rows) console.log(`  ${name.padEnd(36)} ${formatGib(bytes)}`);
  console.log(`  ${"peak total".padEnd(36)} ${formatGib(peakTotal)} (budget ${formatGib(BUDGET_BYTES)})`);
  if (overBudget) {
    console.error("ram-check: over the 8 GiB budget");
    process.exitCode = 1;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
}

if (isMainModule()) {
  await runCli(process.argv.slice(2));
}

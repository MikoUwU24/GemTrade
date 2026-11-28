// Source->browser latency probe (architecture §5.7.5, AT-S4-10). Not run by CI.
//
// Under replay a tick's `ts` is historical, so it cannot be compared with the browser clock.
// What is measured instead is the pipeline delay of each tick:
//   browser receive time of the first `q` row whose cumulative `vol` includes the tick
//   − wall time the tick was XADDed to md:ticks (its entry id, Valkey clock, corrected to the host clock).
// The processor's quote `vol` is a running sum of tick volumes, so a row includes tick k of a symbol
// once row.vol ≥ base + cum_k; `base` (volume before the analysed window) is calibrated per symbol
// as the offset that matches the most row volumes exactly. The delay includes the processor's and the
// gateway's 1 s coalescing, i.e. it is what a trader sees. Ticks for a symbol count only for tabs that
// had already received that symbol's channel (snap or q) before the tick.
//
// Usage: node e2e/latency-probe.mjs --base http://localhost:4173 --tabs 20 --minutes 16 --out latency.json
import { writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { parseArgs } from "node:util";

import { chromium } from "@playwright/test";

const { values: options } = parseArgs({
  options: {
    base: { type: "string", default: "http://localhost:4173" },
    group: { type: "string", default: "HOSE" },
    tabs: { type: "string", default: "20" },
    minutes: { type: "string", default: "16" },
    out: { type: "string", default: "latency-probe.json" },
    "valkey-host": { type: "string", default: "127.0.0.1" },
    "valkey-port": { type: "string", default: "6380" },
    "lookback-minutes": { type: "string", default: "10" },
  },
});

const ROW_HEIGHT_PX = 36;
const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1000;
const PROGRESS_INTERVAL_MS = 60_000;
const XRANGE_PAGE = 10_000;
const MS_PER_MICROSECOND = 0.001;
const JSON_INDENT = 2;
const P50 = 0.5;
const P95 = 0.95;
const P99 = 0.99;
const PERCENTILES = [P50, P95, P99];
const PERCENT = 100;
const CRLF_LENGTH = 2;
const FIELD_PAIR = 2;
const HALVES = 2;
const ROW_SYM = 2;
const ROW_VOL = 3;
const SNAP_SYM = 1;
const ACTIVE_SYMBOLS = ["ACB", "FPT", "HPG", "MSN", "MWG", "SSI", "TCB", "VCB", "VIC", "VNM"];

function sendValkeyCommand(socketOptions, parts) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketOptions, () => {
      const lines = [`*${parts.length}`, ...parts.flatMap((part) => [`$${Buffer.byteLength(String(part))}`, String(part)])];
      socket.write(`${lines.join("\r\n")}\r\n`);
    });
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const parsed = parseResp(buffer, 0);
      if (parsed === undefined) return;
      socket.end();
      if (parsed.value instanceof Error) reject(parsed.value);
      else resolve(parsed.value);
    });
    socket.on("error", reject);
  });
}

/** Minimal RESP2 parser; undefined until the whole reply is buffered. */
function parseResp(buffer, offset) {
  const lineEnd = buffer.indexOf("\r\n", offset);
  if (lineEnd === -1) return undefined;
  const type = String.fromCodePoint(buffer[offset]);
  const header = buffer.toString("utf8", offset + 1, lineEnd);
  const next = lineEnd + CRLF_LENGTH;
  if (type === "+") return { value: header, next };
  if (type === "-") return { value: new Error(header), next };
  if (type === ":") return { value: Number(header), next };
  if (type === "$") {
    const length = Number(header);
    if (length === -1) return { value: null, next };
    if (buffer.length < next + length + CRLF_LENGTH) return undefined;
    return { value: buffer.toString("utf8", next, next + length), next: next + length + CRLF_LENGTH };
  }
  const count = Number(header);
  if (count === -1) return { value: null, next };
  const items = [];
  let cursor = next;
  for (let index = 0; index < count; index += 1) {
    const item = parseResp(buffer, cursor);
    if (item === undefined) return undefined;
    items.push(item.value);
    cursor = item.next;
  }
  return { value: items, next: cursor };
}

/** Valkey clock minus host clock (ms), from TIME bracketed by two host reads. */
async function valkeyClockOffsetMs(socketOptions) {
  const before = Date.now();
  const [seconds, microseconds] = await sendValkeyCommand(socketOptions, ["TIME"]);
  const after = Date.now();
  const valkeyMs = Number(seconds) * MS_PER_SECOND + Number(microseconds) * MS_PER_MICROSECOND;
  return { offsetMs: valkeyMs - (before + after) / HALVES, uncertaintyMs: (after - before) / HALVES };
}

async function readTicks(socketOptions, fromMs, toMs) {
  const ticks = [];
  let start = String(fromMs);
  for (;;) {
    const page = await sendValkeyCommand(socketOptions, ["XRANGE", "md:ticks", start, String(toMs), "COUNT", XRANGE_PAGE]);
    for (const [id, flat] of page) {
      const fields = Object.fromEntries(flat.flatMap((value, index) => (index % FIELD_PAIR === 0 ? [[value, flat[index + 1]]] : [])));
      ticks.push({ id, addedMs: Number(id.split("-")[0]), sym: fields.sym, vol: Number(fields.vol) });
    }
    if (page.length < XRANGE_PAGE) return ticks;
    start = `(${page.at(-1)[0]}`;
  }
}

function installReceiveRecorder() {
  const recorder = { rows: [], snaps: [] };
  globalThis.__latencyProbe = recorder;
  const NativeWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = class extends NativeWebSocket {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", (event) => {
        const receivedMs = Date.now();
        const frame = JSON.parse(event.data);
        if (frame.t === "q") for (const row of frame.d) recorder.rows.push([receivedMs, frame.ts, row[0], row[4]]);
        if (frame.t === "snap" && frame.ch.startsWith("q:")) recorder.snaps.push([receivedMs, frame.ch.slice("q:".length), frame.d?.vol ?? null]);
      });
    }
  };
}

async function openTab(browser, index) {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    extraHTTPHeaders: { "CF-Connecting-IP": `198.51.100.${index + 1}` },
  });
  const page = await context.newPage();
  await page.addInitScript(installReceiveRecorder);
  await page.goto(`${options.base}/board?group=${options.group}`);
  await page.locator("tr[data-symbol]").first().waitFor();
  const target = ACTIVE_SYMBOLS[index % ACTIVE_SYMBOLS.length];
  await page.evaluate(
    async ({ group, symbol, rowHeight }) => {
      const response = await fetch(`/api/v1/quotes?group=${group}`);
      const symbols = (await response.json()).quotes.map((quote) => quote.sym);
      const scroller = document.querySelector("div.overflow-auto:has(table)");
      scroller.scrollTop = Math.max(0, symbols.indexOf(symbol)) * rowHeight;
    },
    { group: options.group, symbol: target, rowHeight: ROW_HEIGHT_PX },
  );
  return page;
}

function percentile(sorted, fraction) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

function summarize(values) {
  const sorted = [...values].sort((left, right) => left - right);
  if (sorted.length === 0) return { count: 0 };
  const summary = { count: sorted.length, max: sorted.at(-1) };
  for (const fraction of PERCENTILES) summary[`p${Math.round(fraction * PERCENT)}`] = percentile(sorted, fraction);
  return summary;
}

/** Offset between the processor's running volume and the window's tick sums that matches most rows. */
function calibrateBase(rowVolumes, cumulative) {
  const cumulativeSet = new Set(cumulative);
  const distinctRows = [...new Set(rowVolumes)];
  const candidates = new Set(cumulative.map((sum) => distinctRows[0] - sum));
  let best = { base: 0, matched: -1 };
  for (const base of candidates) {
    const matched = distinctRows.filter((volume) => cumulativeSet.has(volume - base)).length;
    if (matched > best.matched) best = { base, matched };
  }
  return { ...best, distinctRows: distinctRows.length };
}

function firstIndexAtLeast(rows, volume) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle].maxVolumeSoFar >= volume) high = middle;
    else low = middle + 1;
  }
  return low;
}

function analyseSymbol({ sym, ticks, tabs }) {
  const cumulative = [];
  let running = 0;
  for (const tick of ticks) {
    running += tick.vol;
    cumulative.push(running);
  }
  const allRowVolumes = tabs.flatMap((tab) => tab.rows.filter((row) => row[ROW_SYM] === sym).map((row) => row[ROW_VOL]));
  if (allRowVolumes.length === 0 || ticks.length === 0) return undefined;
  const calibration = calibrateBase(allRowVolumes, cumulative);
  const endToEnd = [];
  const ingestToGateway = [];
  let censored = 0;
  for (const tab of tabs) {
    const firstSeen = Math.min(
      ...tab.snaps.filter((snap) => snap[SNAP_SYM] === sym).map((snap) => snap[0]),
      ...tab.rows.filter((row) => row[ROW_SYM] === sym).map((row) => row[0]),
    );
    if (!Number.isFinite(firstSeen)) continue;
    let maxVolumeSoFar = 0;
    const rows = tab.rows
      .filter((row) => row[ROW_SYM] === sym)
      .map(([receivedMs, gatewayMs, , volume]) => {
        maxVolumeSoFar = Math.max(maxVolumeSoFar, volume);
        return { receivedMs, gatewayMs, maxVolumeSoFar };
      });
    ticks.forEach((tick, index) => {
      if (tick.hostMs < firstSeen || tick.vol === 0) return;
      const rowIndex = firstIndexAtLeast(rows, calibration.base + cumulative[index]);
      const row = rows[rowIndex];
      if (row === undefined) {
        censored += 1;
        return;
      }
      endToEnd.push(row.receivedMs - tick.hostMs);
      ingestToGateway.push(row.gatewayMs - tick.hostMs);
    });
  }
  return { sym, calibration, endToEnd, ingestToGateway, censored };
}

const socketOptions = { host: options["valkey-host"], port: Number(options["valkey-port"]) };
const browser = await chromium.launch();
const pages = [];
for (let index = 0; index < Number(options.tabs); index += 1) pages.push(await openTab(browser, index));
const clockAtStart = await valkeyClockOffsetMs(socketOptions);
const startedMs = Date.now();
console.log(`opened ${pages.length} tabs; Valkey clock offset ${clockAtStart.offsetMs.toFixed(1)} ms`);
const runMs = Number(options.minutes) * MS_PER_MINUTE;
while (Date.now() - startedMs < runMs) {
  await new Promise((resolve) => setTimeout(resolve, PROGRESS_INTERVAL_MS));
  const counts = await Promise.all(pages.map((page) => page.evaluate(() => globalThis.__latencyProbe.rows.length)));
  console.log(`${((Date.now() - startedMs) / MS_PER_MINUTE).toFixed(1)} min, q rows per tab: ${counts.join(",")}`);
}
const endedMs = Date.now();
const tabs = await Promise.all(pages.map((page) => page.evaluate(() => globalThis.__latencyProbe)));
await browser.close();
const clockAtEnd = await valkeyClockOffsetMs(socketOptions);
const offsetMs = (clockAtStart.offsetMs + clockAtEnd.offsetMs) / HALVES;
const lookbackMs = Number(options["lookback-minutes"]) * MS_PER_MINUTE;
const rawTicks = await readTicks(socketOptions, Math.round(startedMs + offsetMs - lookbackMs), Math.round(endedMs + offsetMs));
const ticks = rawTicks.map((tick) => ({ ...tick, hostMs: tick.addedMs - offsetMs }));
const symbols = [...new Set(tabs.flatMap((tab) => tab.rows.map((row) => row[ROW_SYM])))];
const perSymbol = symbols
  .map((sym) => analyseSymbol({ sym, ticks: ticks.filter((tick) => tick.sym === sym), tabs }))
  .filter(Boolean);
const endToEnd = perSymbol.flatMap((result) => result.endToEnd);
const ingestToGateway = perSymbol.flatMap((result) => result.ingestToGateway);
const report = {
  options,
  window: { startedAt: new Date(startedMs).toISOString(), endedAt: new Date(endedMs).toISOString(), minutes: (endedMs - startedMs) / MS_PER_MINUTE },
  clock: { atStart: clockAtStart, atEnd: clockAtEnd, appliedOffsetMs: offsetMs },
  ticksRead: ticks.length,
  qRowsPerTab: tabs.map((tab) => tab.rows.length),
  endToEndMs: summarize(endToEnd),
  ingestToGatewaySendMs: summarize(ingestToGateway),
  censoredTickTabPairs: perSymbol.reduce((sum, result) => sum + result.censored, 0),
  perSymbol: perSymbol.map(({ sym, calibration, endToEnd: values, censored }) => ({ sym, calibration, censored, endToEndMs: summarize(values) })),
};
writeFileSync(options.out, JSON.stringify(report, null, JSON_INDENT));
console.log(JSON.stringify({ ...report, perSymbol: undefined }, null, JSON_INDENT));
for (const entry of report.perSymbol) console.log(JSON.stringify(entry));

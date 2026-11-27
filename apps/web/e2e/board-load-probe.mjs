// Board load probe (technical-design §9 #3/#4): N guest tabs on /board, each with its own
// CF-Connecting-IP so the per-IP guest cap does not apply (needs API TRUST_PROXY=127.0.0.1),
// a WebSocket wrapper that counts frames and close codes, and rAF FPS windows on tab 0.
// Usage: node e2e/board-load-probe.mjs --base http://localhost:4173 --tabs 20 --minutes 32 --out probe.json
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { chromium } from "@playwright/test";

const { values: options } = parseArgs({
  options: {
    base: { type: "string", default: "http://localhost:4173" },
    group: { type: "string", default: "HOSE" },
    tabs: { type: "string", default: "20" },
    minutes: { type: "string", default: "32" },
    out: { type: "string", default: "board-load-probe.json" },
    "fps-at": { type: "string", default: "3,14,28" },
    "fps-seconds": { type: "string", default: "60" },
  },
});

const ROW_HEIGHT_PX = 36;
const SAMPLE_INTERVAL_MS = 10_000;
const LONG_FRAME_MS = 50;
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60_000;
const P95 = 0.95;
const DECIMALS = 2;
const JSON_INDENT = 2;
const tabCount = Number(options.tabs);
const runMs = Number(options.minutes) * MS_PER_MINUTE;
const fpsWindowMs = Number(options["fps-seconds"]) * MS_PER_SECOND;
const fpsAtMinutes = options["fps-at"].split(",").map(Number);

function installWebSocketProbe() {
  const probe = { opened: 0, open: 0, closes: [], frames: {}, qRows: 0, firstFrameAt: 0, lastFrameAt: 0, channels: new Set() };
  globalThis.__wsProbe = probe;
  const NativeWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = class extends NativeWebSocket {
    constructor(...args) {
      super(...args);
      this.addEventListener("open", () => {
        probe.opened += 1;
        probe.open += 1;
      });
      this.addEventListener("close", (event) => {
        probe.open -= 1;
        probe.closes.push(event.code);
      });
      this.addEventListener("message", (event) => {
        const frame = JSON.parse(event.data);
        probe.frames[frame.t] = (probe.frames[frame.t] ?? 0) + 1;
        if (frame.t === "q") probe.qRows += frame.d.length;
        const now = performance.now();
        probe.firstFrameAt ||= now;
        probe.lastFrameAt = now;
      });
    }
    send(data) {
      const command = JSON.parse(data);
      for (const channel of command.ch ?? []) {
        if (command.op === "sub") probe.channels.add(channel);
        if (command.op === "unsub") probe.channels.delete(channel);
      }
      super.send(data);
    }
  };
}

const readProbe = (page) =>
  page.evaluate(() => {
    const probe = globalThis.__wsProbe;
    return { ...probe, channels: probe.channels.size, at: performance.now() };
  });

async function scrollToRow(page, symbol) {
  await page.evaluate(
    ({ target, rowHeight }) => {
      const scroller = document.querySelector("div.overflow-auto:has(table)");
      const index = [...JSON.parse(sessionStorage.getItem("probeSymbols") ?? "[]")].indexOf(target);
      scroller.scrollTop = Math.max(0, index) * rowHeight;
    },
    { target: symbol, rowHeight: ROW_HEIGHT_PX },
  );
}

/** rAF frame deltas over `durationMs`; with `scrollRows` the board scrolls top->bottom->top continuously. */
function measureFrames({ durationMs, scrollRows, longFrameMs, msPerSecond, p95 }) {
  return new Promise((resolve) => {
    const scroller = document.querySelector("div.overflow-auto:has(table)");
    const deltas = [];
    let flashes = 0;
    const observer = new MutationObserver((records) => {
      for (const record of records) if (/flash-(up|down)/.test(record.target.className)) flashes += 1;
    });
    observer.observe(scroller, { subtree: true, attributes: true, attributeFilter: ["class"] });
    const started = performance.now();
    let previous = started;
    let direction = 1;
    const tick = (now) => {
      deltas.push(now - previous);
      previous = now;
      if (scrollRows) {
        const max = scroller.scrollHeight - scroller.clientHeight;
        scroller.scrollTop += direction * scrollRows;
        if (scroller.scrollTop >= max || scroller.scrollTop <= 0) direction = -direction;
      }
      if (now - started < durationMs) return requestAnimationFrame(tick);
      observer.disconnect();
      const sorted = [...deltas.slice(1)].sort((left, right) => left - right);
      const elapsed = now - started;
      resolve({
        fps: Number(((sorted.length * msPerSecond) / elapsed).toFixed(1)),
        p95FrameMs: Number(sorted[Math.floor(sorted.length * p95)].toFixed(1)),
        maxFrameMs: Number(sorted.at(-1).toFixed(1)),
        longFrames: sorted.filter((delta) => delta > longFrameMs).length,
        flashesPerSecond: Number(((flashes * msPerSecond) / elapsed).toFixed(1)),
        rowsInDom: scroller.querySelectorAll("tr[data-symbol]").length,
      });
    };
    requestAnimationFrame(tick);
  });
}

async function openTab(browser, index) {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    extraHTTPHeaders: { "CF-Connecting-IP": `198.51.100.${index + 1}` },
  });
  const page = await context.newPage();
  await page.addInitScript(installWebSocketProbe);
  await page.goto(`${options.base}/board?group=${options.group}`);
  await page.locator("tr[data-symbol]").first().waitFor();
  const symbols = await page.evaluate(async (group) => {
    const response = await fetch(`/api/v1/quotes?group=${group}`);
    const body = await response.json();
    const list = body.quotes.map((quote) => quote.sym);
    sessionStorage.setItem("probeSymbols", JSON.stringify(list));
    return list;
  }, options.group);
  return { page, symbols };
}

async function measureFps(page, label, elapsedMinutes) {
  await scrollToRow(page, "FPT");
  const steady = await page.evaluate(measureFrames, { durationMs: fpsWindowMs, scrollRows: 0, longFrameMs: LONG_FRAME_MS, msPerSecond: MS_PER_SECOND, p95: P95 });
  const scrolling = await page.evaluate(measureFrames, { durationMs: fpsWindowMs, scrollRows: 0.5, longFrameMs: LONG_FRAME_MS, msPerSecond: MS_PER_SECOND, p95: P95 });
  await scrollToRow(page, "FPT");
  console.log(`[fps ${label} @${elapsedMinutes}m] steady`, steady, "scrolling", scrolling);
  return { label, elapsedMinutes, steady, scrolling };
}

const browser = await chromium.launch();
const tabs = [];
for (let index = 0; index < tabCount; index += 1) tabs.push(await openTab(browser, index));
const activeSymbols = ["ACB", "FPT", "HPG", "MSN", "MWG", "SSI", "TCB", "VCB", "VIC", "VNM"];
await Promise.all(tabs.map(({ page }, index) => scrollToRow(page, activeSymbols[index % activeSymbols.length])));
console.log(`board rows: ${tabs[0].symbols.length}; opened ${tabs.length} tabs`);

const started = Date.now();
const samples = [];
const fpsRuns = [];
const pendingFps = [...fpsAtMinutes];
while (Date.now() - started < runMs) {
  const elapsedMinutes = (Date.now() - started) / MS_PER_MINUTE;
  const probes = await Promise.all(tabs.map(({ page }) => readProbe(page)));
  const sample = {
    at: new Date().toISOString(),
    elapsedMinutes: Number(elapsedMinutes.toFixed(DECIMALS)),
    openSockets: probes.reduce((sum, probe) => sum + probe.open, 0),
    closeCodes: probes.flatMap((probe) => probe.closes),
    channelsPerTab: probes.map((probe) => probe.channels),
    qFramesPerTab: probes.map((probe) => probe.frames.q ?? 0),
    qRowsPerTab: probes.map((probe) => probe.qRows),
  };
  samples.push(sample);
  console.log(JSON.stringify({ ...sample, channelsPerTab: undefined, qRowsPerTab: undefined }));
  if (pendingFps.length > 0 && elapsedMinutes >= pendingFps[0]) {
    fpsRuns.push(await measureFps(tabs[0].page, `run${fpsRuns.length + 1}`, Number(elapsedMinutes.toFixed(1))));
    pendingFps.shift();
  } else {
    await new Promise((resolve) => setTimeout(resolve, SAMPLE_INTERVAL_MS));
  }
}

const finalProbes = await Promise.all(tabs.map(({ page }) => readProbe(page)));
writeFileSync(options.out, JSON.stringify({ options, rows: tabs[0].symbols.length, samples, fpsRuns, finalProbes }, null, JSON_INDENT));
await browser.close();

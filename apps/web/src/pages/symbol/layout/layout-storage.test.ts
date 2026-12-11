import { DEFAULT_CHART_LAYOUT } from "@gemtrade/contracts";
import { afterEach, expect, it, vi } from "vitest";

import { readGuestLayout, removeGuestLayout, writeGuestLayout } from "./layout-storage";

const symbol = "FPT";
const key = "gemtrade:chart-layout:FPT";
afterEach(() => vi.unstubAllGlobals());

it("round trips a layout by symbol and removes it after upload", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (name: string) => data.get(name), setItem: (name: string, value: string) => data.set(name, value), removeItem: (name: string) => data.delete(name) });
  writeGuestLayout(symbol, DEFAULT_CHART_LAYOUT);
  expect(data.has(key)).toBe(true);
  expect(readGuestLayout(symbol)).toEqual(DEFAULT_CHART_LAYOUT);
  data.set(key, '{"chartType":"garbage"}');
  expect(readGuestLayout(symbol)).toBeNull();
  removeGuestLayout(symbol);
  expect(data.has(key)).toBe(false);
});

it("keeps the chart usable if browser storage throws", () => {
  const denied = () => { throw new Error("storage denied"); };
  vi.stubGlobal("localStorage", { getItem: denied, setItem: denied, removeItem: denied });
  expect(readGuestLayout(symbol)).toBeNull();
  expect(() => writeGuestLayout(symbol, DEFAULT_CHART_LAYOUT)).not.toThrow();
  expect(() => removeGuestLayout(symbol)).not.toThrow();
});

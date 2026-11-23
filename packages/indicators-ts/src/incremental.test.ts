import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  computeIndicator,
  createAtr,
  createBollinger,
  createEma,
  createMacd,
  createRsi,
  createSma,
  createStochastic,
  createVolumeMa,
} from "./index.js";

const TOLERANCE = 1e-6;
const MAX_LENGTH = 300;
const MIN_PRICE = 1;
const MAX_PRICE = 1e6;
const MIN_PERIOD = 2;
const MAX_PERIOD = 50;
const SMALL_PERIOD = 2;

describe("create* period validation", () => {
  const factories: Record<string, () => unknown> = {
    sma: () => createSma(0),
    ema: () => createEma(0),
    rsi: () => createRsi(0),
    volumeMa: () => createVolumeMa(0),
    atr: () => createAtr(0),
    macd: () => createMacd(0, SMALL_PERIOD, 1),
    bollinger: () => createBollinger(0, SMALL_PERIOD),
    stochastic: () => createStochastic(0, 1, 1),
  };
  for (const [name, factory] of Object.entries(factories)) {
    it(`${name} throws RangeError for period 0`, () => {
      expect(factory).toThrow(RangeError);
    });
  }
});

describe("sma property", () => {
  it("matches the directly computed window mean", () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: MIN_PRICE, max: MAX_PRICE, noNaN: true }), {
          minLength: 0,
          maxLength: MAX_LENGTH,
        }),
        fc.integer({ min: MIN_PERIOD, max: MAX_PERIOD }),
        (close, n) => {
          const series = { close, high: close, low: close, volume: close };
          const value = computeIndicator({ id: "sma", n }, series).value ?? [];
          close.forEach((_, index) => {
            if (index < n - 1) {
              expect(value[index]).toBeNull();
              return;
            }
            const window = close.slice(index - n + 1, index + 1);
            const mean = window.reduce((sum, x) => sum + x, 0) / n;
            expect(Math.abs((value[index] as number) - mean)).toBeLessThanOrEqual(
              TOLERANCE * Math.max(1, Math.abs(mean)),
            );
          });
        },
      ),
    );
  });
});

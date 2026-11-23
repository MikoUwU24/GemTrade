import type { IndicatorParams } from "@gemtrade/contracts";
import { createAtr } from "./atr.js";
import { createBollinger } from "./bollinger.js";
import { createEma } from "./ema.js";
import { createMacd } from "./macd.js";
import { createRsi } from "./rsi.js";
import { createSma } from "./sma.js";
import { createStochastic } from "./stochastic.js";
import type { OhlcvSeries, Stream } from "./types.js";
import { createVolumeMa } from "./volume-ma.js";

type Column = (number | null)[];
type Outputs = Record<string, Column>;

function runStream<I, O>(stream: Stream<I, O>, inputs: readonly I[]): O[] {
  return inputs.map((input) => stream.next(input));
}

function runScalar<I>(stream: Stream<I, number | null>, inputs: readonly I[]): Outputs {
  return { value: runStream(stream, inputs) };
}

function pick<T extends object, K extends keyof T>(points: (T | null)[], key: K): (T[K] | null)[] {
  return points.map((point) => (point === null ? null : point[key]));
}

function toHlc(series: OhlcvSeries) {
  return series.close.map((close, index) => ({
    high: series.high[index] ?? close,
    low: series.low[index] ?? close,
    close,
  }));
}

export function computeIndicator(params: IndicatorParams, series: OhlcvSeries): Outputs {
  switch (params.id) {
    case "sma":
      return runScalar(createSma(params.n), series.close);
    case "ema":
      return runScalar(createEma(params.n), series.close);
    case "rsi":
      return runScalar(createRsi(params.n), series.close);
    case "volumeMa":
      return runScalar(createVolumeMa(params.n), series.volume);
    case "atr":
      return runScalar(createAtr(params.n), toHlc(series));
    case "macd": {
      const points = runStream(createMacd(params.fast, params.slow, params.signal), series.close);
      return { macd: pick(points, "macd"), signal: pick(points, "signal"), hist: pick(points, "hist") };
    }
    case "bollinger": {
      const points = runStream(createBollinger(params.n, params.k), series.close);
      return { upper: pick(points, "upper"), middle: pick(points, "middle"), lower: pick(points, "lower") };
    }
    case "stochastic": {
      const points = runStream(createStochastic(params.k, params.smooth, params.d), toHlc(series));
      return { k: pick(points, "k"), d: pick(points, "d") };
    }
  }
}

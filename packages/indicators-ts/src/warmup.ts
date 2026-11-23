import type { IndicatorParams } from "@gemtrade/contracts";

const SMOOTHED_WARMUP_FACTOR = 3;
const STOCHASTIC_WARMUP_OFFSET = 2;

export function warmupBars(params: IndicatorParams): number {
  switch (params.id) {
    case "sma":
    case "bollinger":
    case "volumeMa":
      return params.n;
    case "ema":
    case "rsi":
    case "atr":
      return SMOOTHED_WARMUP_FACTOR * params.n;
    case "macd":
      return SMOOTHED_WARMUP_FACTOR * params.slow + params.signal;
    case "stochastic":
      return params.k + params.smooth + params.d - STOCHASTIC_WARMUP_OFFSET;
  }
}

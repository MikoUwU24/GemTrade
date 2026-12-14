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

// Weight left on a smoothed indicator's seed after historyBars; at 1e-8 a run that starts late
// reproduces the full-history value to the 1e-6 of BR-24. Mirrors gemtrade_data history_bars.
const SEED_WEIGHT_LIMIT = 1e-8;

const EMA_ALPHA_NUMERATOR = 2;

/** EMA smoothing factor 2 / (n + 1). */
function emaAlpha(period: number): number {
  return EMA_ALPHA_NUMERATOR / (period + 1);
}

function decayBars(alpha: number): number {
  return Math.ceil(Math.log(SEED_WEIGHT_LIMIT) / Math.log(1 - alpha));
}

/**
 * History a late-starting run needs to match a full-history run (BR-24): the warm-up plus, for
 * EMA, Wilder RSI/ATR and MACD, the bars their seed takes to fade below SEED_WEIGHT_LIMIT.
 */
export function historyBars(params: IndicatorParams): number {
  const warmup = warmupBars(params);
  switch (params.id) {
    case "ema":
      return warmup + decayBars(emaAlpha(params.n));
    case "rsi":
    case "atr":
      return warmup + decayBars(1 / params.n);
    case "macd":
      return warmup + decayBars(emaAlpha(params.slow)) + decayBars(emaAlpha(params.signal));
    default:
      return warmup;
  }
}

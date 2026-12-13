import { CURRENCY_MINOR_DIGITS, type WalletCurrency } from "@gemtrade/contracts";

import { assertSafeInt, BPS_DENOMINATOR } from "./money.js";

const FX_DECIMALS = 8;
const ZERO_BIGINT = 0n;
const TEN_BIGINT = 10n;
const BPS_DENOMINATOR_BIGINT = BigInt(BPS_DENOMINATOR);
const RATE_DECIMAL_PATTERN = /^\d+(?:\.\d{1,8})?$/;

export const FX_RATE_SCALE = 100_000_000n;

export interface FxRates {
  readonly EURUSD: string;
  readonly GBPUSD: string;
  readonly USDJPY: string;
}

export interface RationalRate {
  readonly num: bigint;
  readonly den: bigint;
}

export interface ApplyFxInput {
  readonly amountFromMinor: number;
  readonly from: WalletCurrency;
  readonly to: WalletCurrency;
  readonly rate: RationalRate;
  readonly spreadBps: number;
}

/** Parses a positive decimal FX rate string into a bigint scaled by 10^8 (no floats). */
export function parseFxRate(raw: string): bigint {
  if (!RATE_DECIMAL_PATTERN.test(raw)) {
    throw new RangeError(`Invalid FX rate decimal string: ${JSON.stringify(raw)}`);
  }
  const [wholePart, fractionPart = ""] = raw.split(".");
  const scaled = BigInt(wholePart!) * FX_RATE_SCALE + BigInt(fractionPart.padEnd(FX_DECIMALS, "0"));
  if (scaled <= ZERO_BIGINT) {
    throw new RangeError(`FX rate must be positive (got ${JSON.stringify(raw)})`);
  }
  return scaled;
}

function gcdBigInt(left: bigint, right: bigint): bigint {
  let first = left;
  let second = right;
  while (second !== ZERO_BIGINT) {
    const remainder = first % second;
    first = second;
    second = remainder;
  }
  return first;
}

function reduceRational(numerator: bigint, denominator: bigint): RationalRate {
  const divisor = gcdBigInt(numerator, denominator);
  return { num: numerator / divisor, den: denominator / divisor };
}

function usdPerMajorUnit(
  currency: WalletCurrency,
  parsed: { readonly eurUsd: bigint; readonly gbpUsd: bigint; readonly usdJpy: bigint },
): RationalRate {
  switch (currency) {
    case "USD": {
      return { num: 1n, den: 1n };
    }
    case "EUR": {
      return { num: parsed.eurUsd, den: FX_RATE_SCALE };
    }
    case "GBP": {
      return { num: parsed.gbpUsd, den: FX_RATE_SCALE };
    }
    case "JPY": {
      return { num: FX_RATE_SCALE, den: parsed.usdJpy };
    }
  }
}

/** BR-189: rational quote (major units of `to` per 1 major unit of `from`), crossed through USD. */
export function fxQuote(from: WalletCurrency, to: WalletCurrency, rates: FxRates): RationalRate {
  const parsed = {
    eurUsd: parseFxRate(rates.EURUSD),
    gbpUsd: parseFxRate(rates.GBPUSD),
    usdJpy: parseFxRate(rates.USDJPY),
  };
  if (from === to) {
    return { num: 1n, den: 1n };
  }
  const fromUsd = usdPerMajorUnit(from, parsed);
  const toUsd = usdPerMajorUnit(to, parsed);
  return reduceRational(fromUsd.num * toUsd.den, fromUsd.den * toUsd.num);
}

/** BR-189: converts minor units with spread against the user, floored toward 0. */
export function applyFx(input: ApplyFxInput): number {
  const { amountFromMinor, from, to, rate, spreadBps } = input;
  assertSafeInt(amountFromMinor, "amountFromMinor");
  assertSafeInt(spreadBps, "spreadBps");
  if (amountFromMinor < 0) {
    throw new RangeError(`amountFromMinor must be non-negative (got ${String(amountFromMinor)})`);
  }
  if (spreadBps < 0 || spreadBps >= BPS_DENOMINATOR) {
    throw new RangeError(`spreadBps must be in [0, ${String(BPS_DENOMINATOR)}) (got ${String(spreadBps)})`);
  }
  if (rate.num <= ZERO_BIGINT || rate.den <= ZERO_BIGINT) {
    throw new RangeError(`FX rate numerator and denominator must be positive (got ${String(rate.num)}/${String(rate.den)})`);
  }
  const fromScale = TEN_BIGINT ** BigInt(CURRENCY_MINOR_DIGITS[from]);
  const toScale = TEN_BIGINT ** BigInt(CURRENCY_MINOR_DIGITS[to]);
  const numerator = BigInt(amountFromMinor) * rate.num * BigInt(BPS_DENOMINATOR - spreadBps) * toScale;
  const denominator = rate.den * BPS_DENOMINATOR_BIGINT * fromScale;
  return assertSafeInt(Number(numerator / denominator), "applyFxResult");
}

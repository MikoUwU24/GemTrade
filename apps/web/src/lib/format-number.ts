const MAX_FRACTION_DIGITS = 2;
const LOCALE = "vi-VN";

const VI_NUMBER_FORMAT = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: MAX_FRACTION_DIGITS });

/** Formats indicator values and volumes the Vietnamese way with at most 2 decimals: `1.688,79`. */
export function formatNumber(value: number): string {
  return VI_NUMBER_FORMAT.format(value);
}

/** Prices always show exactly `priceScale` decimals, so `1697.1` at scale 2 reads `1.697,10`. */
export function createPriceFormatter(priceScale: number): (price: number) => string {
  const format = new Intl.NumberFormat(LOCALE, {
    minimumFractionDigits: priceScale,
    maximumFractionDigits: priceScale,
  });
  return (price) => format.format(price);
}

const DECIMAL_BASE = 10;

/**
 * Trading prices are integers scaled by 10^priceScale (futures 1.300,0 is stored as 13000);
 * this divides before formatting so the user sees the exchange's notation.
 */
export function createScaledPriceFormatter(priceScale: number): (scaledPrice: number) => string {
  const format = createPriceFormatter(priceScale);
  const divisor = DECIMAL_BASE ** priceScale;
  return (scaledPrice) => format(scaledPrice / divisor);
}

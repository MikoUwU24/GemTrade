const MAX_FRACTION_DIGITS = 2;

const VI_NUMBER_FORMAT = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: MAX_FRACTION_DIGITS });

/** Formats prices and indicator values the Vietnamese way: `1.688,79`. */
export function formatNumber(value: number): string {
  return VI_NUMBER_FORMAT.format(value);
}

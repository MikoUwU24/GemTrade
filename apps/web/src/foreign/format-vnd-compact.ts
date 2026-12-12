const BILLION = 1_000_000_000;
const MILLION = 1_000_000;
const COMPACT = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const WHOLE = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });

/** VND value in Vietnamese compact units: "108,9 tỷ", "950 tr", plain digits under one million. */
export function formatVndCompact(value: number): string {
  const magnitude = Math.abs(value);
  if (magnitude >= BILLION) return `${COMPACT.format(value / BILLION)} tỷ`;
  if (magnitude >= MILLION) return `${COMPACT.format(value / MILLION)} tr`;
  return WHOLE.format(value);
}

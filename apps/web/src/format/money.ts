import { CURRENCY_MINOR_DIGITS, type Currency } from "@gemtrade/contracts";

const LOCALE = "vi-VN";
const DECIMAL_BASE = 10;

const formatterCache = new Map<Currency, Intl.NumberFormat>();

function getMoneyFormatter(currency: Currency): Intl.NumberFormat {
  const cached = formatterCache.get(currency);
  if (cached !== undefined) {
    return cached;
  }
  const minorDigits = CURRENCY_MINOR_DIGITS[currency];
  const created = new Intl.NumberFormat(LOCALE, {
    style: "currency",
    currency,
    minimumFractionDigits: minorDigits,
    maximumFractionDigits: minorDigits,
  });
  formatterCache.set(currency, created);
  return created;
}

/** Formats minor currency units (e.g., USD cents, VND đồng) using vi-VN currency notation. */
export function formatMoney(amountMinor: number, currency: Currency): string {
  const minorDigits = CURRENCY_MINOR_DIGITS[currency];
  const divisor = DECIMAL_BASE ** minorDigits;
  const major = amountMinor === 0 ? 0 : amountMinor / divisor;
  return getMoneyFormatter(currency).format(major);
}

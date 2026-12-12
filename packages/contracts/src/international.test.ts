import { describe, expect, it } from "vitest";

import {
  internationalAccountSchema,
  openInternationalAccountResponseSchema,
} from "./international.js";
import { problemCodeSchema } from "./market.js";
import { ACCOUNT_KINDS, INITIAL_CASH_BY_KIND } from "./trading.js";

const SAMPLE_ID = "3f6c1c52-8a58-4a42-9c1e-2f4f0c1d9a11";
const INITIAL_USD_CENTS = 10_000_000;

describe("international account contracts", () => {
  it("includes international in ACCOUNT_KINDS and INITIAL_CASH_BY_KIND", () => {
    expect(ACCOUNT_KINDS).toContain("international");
    expect(INITIAL_CASH_BY_KIND.international).toBe(INITIAL_USD_CENTS);
  });

  it("validates internationalAccountSchema and openInternationalAccountResponseSchema", () => {
    const account = {
      id: SAMPLE_ID,
      kind: "international" as const,
      wallets: [
        { currency: "USD" as const, available: INITIAL_USD_CENTS, held: 0 },
        { currency: "EUR" as const, available: 0, held: 0 },
        { currency: "GBP" as const, available: 0, held: 0 },
        { currency: "JPY" as const, available: 0, held: 0 },
      ],
      navUsdCents: INITIAL_USD_CENTS,
    };

    expect(internationalAccountSchema.parse(account)).toEqual(account);
    expect(openInternationalAccountResponseSchema.parse({ account })).toEqual({ account });
  });
});

describe("international validation & problem codes", () => {
  it("rejects invalid wallets, negative amounts, or non-international kind", () => {
    const valid = {
      id: SAMPLE_ID,
      kind: "international" as const,
      wallets: [{ currency: "USD" as const, available: 100, held: 0 }],
      navUsdCents: 100,
    };

    expect(internationalAccountSchema.safeParse({ ...valid, kind: "base" }).success).toBe(false);
    expect(internationalAccountSchema.safeParse({ ...valid, navUsdCents: -1 }).success).toBe(false);
    expect(
      internationalAccountSchema.safeParse({
        ...valid,
        wallets: [{ currency: "VND", available: 100, held: 0 }],
      }).success,
    ).toBe(false);
    expect(
      internationalAccountSchema.safeParse({
        ...valid,
        wallets: [{ currency: "USD", available: -1, held: 0 }],
      }).success,
    ).toBe(false);
    expect(
      internationalAccountSchema.safeParse({
        ...valid,
        wallets: [{ currency: "USD", available: 10.5, held: 0 }],
      }).success,
    ).toBe(false);
  });

  it("includes all F-31 international and FX problem codes", () => {
    expect(problemCodeSchema.options).toEqual(
      expect.arrayContaining([
        "ORDER_MARKET_DEGRADED",
        "ORDER_PRICE_LOST",
        "ORDER_INSTRUMENT_OUT_OF_BASKET",
        "INSTRUMENT_MARKET_UNSUPPORTED",
        "ACCOUNT_INTERNATIONAL_EXISTS",
        "FX_ORDER_NOT_FOUND",
        "FX_ORDER_NOT_PENDING",
        "FX_SAME_CURRENCY",
        "FX_CASH_INSUFFICIENT",
      ]),
    );
  });
});

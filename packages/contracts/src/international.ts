import { z } from "zod";

import { walletCurrencySchema } from "./markets.js";

const safeNonNegativeInt = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const walletBalanceSchema = z
  .object({
    currency: walletCurrencySchema,
    available: safeNonNegativeInt,
    held: safeNonNegativeInt,
  })
  .meta({ title: "WalletBalance" });

export const internationalAccountSchema = z
  .object({
    id: z.uuid(),
    kind: z.literal("international"),
    wallets: z.array(walletBalanceSchema),
    navUsdCents: safeNonNegativeInt,
  })
  .meta({ title: "InternationalAccount" });

export const openInternationalAccountResponseSchema = z
  .object({
    account: internationalAccountSchema,
  })
  .meta({ title: "OpenInternationalAccountResponse" });

export type WalletBalance = z.infer<typeof walletBalanceSchema>;
export type InternationalAccount = z.infer<typeof internationalAccountSchema>;
export type OpenInternationalAccountResponse = z.infer<typeof openInternationalAccountResponseSchema>;

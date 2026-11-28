import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { marketRulesSeedSchema, type OrderSide, type OrderType } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { derivativesPolicy } from "./derivatives-policy.js";
import type { FuturesAccountState, FuturesContract } from "./futures.js";
import { CASH_UNIT, isBalanced, SYSTEM_ACCOUNT_ID } from "./ledger.js";
import { buildRuleSet } from "./rule-set.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_PATH = resolve(HERE, "../../contracts/market-rules/seed.json");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
const vn30fRules = buildRuleSet(seed, "2030-01-07").futures;

const USER = "11111111-1111-4111-8111-111111111111";
const CONTRACT: FuturesContract = {
  symbol: "F1",
  vndPerPriceUnit: 10_000,
  lastTradingDate: "2030-01-17",
};
const INSTRUMENT = {
  symbol: "F1",
  kind: "future" as const,
  exchange: "HOSE" as const,
  status: "listed" as const,
};
const LIMITS = { ref: 13_000, ceil: 13_910, floor: 12_090 };
const INITIAL_CASH = 500_000_000;
const ONE_CONTRACT_MARGIN = 22_100_000;
const FITTING_CONTRACTS = 22;
const OVER_CONTRACTS = 23;
const TWELVE_CONTRACTS = 12;
const FILL_OPEN_PRICE = 13_000;
const FILL_CLOSE_PRICE = 13_100;
const EXPECTED_FINAL_CASH = 500_937_815;

function check(
  draft: { side: OrderSide; type: OrderType; quantity: number; limitPrice: number | null },
  overrides: {
    account?: FuturesAccountState;
    netQuantity?: number;
    kind?: "stock" | "future";
  } = {},
) {
  return derivativesPolicy.checkOrder({
    draft,
    instrument: { ...INSTRUMENT, kind: overrides.kind ?? "future" },
    phase: "CONT",
    limits: LIMITS,
    rules: vn30fRules,
    contract: CONTRACT,
    account: overrides.account ?? { cash: INITIAL_CASH, positions: [], openOrders: [] },
    netQuantity: overrides.netQuantity ?? 0,
  });
}

describe("derivativesPolicy checkOrder", () => {
  it("accepts a long 1 LO at 1,300.0 with margin 22,100,000 (demo)", () => {
    expect(check({ side: "buy", type: "LO", quantity: 1, limitPrice: 13_000 })).toEqual({
      ok: true,
      marginPrice: 13_000,
      requiredMargin: ONE_CONTRACT_MARGIN,
    });
  });

  it("22 contracts fit, 23 do not (BR-52)", () => {
    expect(check({ side: "buy", type: "LO", quantity: FITTING_CONTRACTS, limitPrice: 13_000 }).ok).toBe(
      true,
    );
    expect(check({ side: "buy", type: "LO", quantity: OVER_CONTRACTS, limitPrice: 13_000 })).toMatchObject(
      {
        ok: false,
        code: "ORDER_MARGIN_INSUFFICIENT",
      },
    );
  });

  it("a closing order needs no margin even when margin is exhausted", () => {
    const exhausted: FuturesAccountState = {
      cash: 0,
      positions: [
        {
          symbol: "F1",
          netQuantity: 2,
          avgPrice: 13_000,
          lastSettlePrice: null,
          markPrice: 13_000,
          vndPerPriceUnit: 10_000,
        },
      ],
      openOrders: [],
    };
    expect(
      check({ side: "sell", type: "LO", quantity: 2, limitPrice: 13_000 }, { account: exhausted, netQuantity: 2 }),
    ).toEqual({
      ok: true,
      marginPrice: 13_000,
      requiredMargin: 0,
    });
  });

  it("MKT margin uses the ceiling", () => {
    expect(check({ side: "sell", type: "MKT", quantity: 1, limitPrice: null })).toMatchObject({
      ok: true,
      marginPrice: LIMITS.ceil,
    });
  });
});

describe("derivativesPolicy checkOrder rejections", () => {
  it.each([["ATO"], ["ATC"]] as const)("%s → ORDER_TYPE_NOT_SUPPORTED", (type) => {
    expect(check({ side: "buy", type, quantity: 1, limitPrice: null })).toMatchObject({
      ok: false,
      code: "ORDER_TYPE_NOT_SUPPORTED",
    });
  });

  it("a stock → ORDER_INSTRUMENT_NOT_TRADABLE", () => {
    expect(
      check({ side: "buy", type: "LO", quantity: 1, limitPrice: 13_000 }, { kind: "stock" }),
    ).toMatchObject({
      ok: false,
      code: "ORDER_INSTRUMENT_NOT_TRADABLE",
    });
  });

  it("open orders reserve margin on their full remaining quantity", () => {
    const account: FuturesAccountState = {
      cash: INITIAL_CASH,
      positions: [],
      openOrders: [
        { remainingQuantity: TWELVE_CONTRACTS, marginPrice: 13_000, vndPerPriceUnit: 10_000 },
      ],
    };
    expect(
      check({ side: "buy", type: "LO", quantity: TWELVE_CONTRACTS, limitPrice: 13_000 }, { account }),
    ).toMatchObject({
      ok: false,
      code: "ORDER_MARGIN_INSUFFICIENT",
    });
  });
});

describe("derivativesPolicy postings", () => {
  it("fill postings: buy 1 @13,000 then sell 1 @13,100 nets +1,000,000 - fees - taxes (§6.5 AC)", () => {
    const openFill = derivativesPolicy.fillPostings({
      accountId: USER,
      symbol: "F1",
      side: "buy",
      fill: { quantity: 1, price: FILL_OPEN_PRICE },
      position: { netQuantity: 0, avgPrice: 0, lastSettlePrice: null },
      contract: CONTRACT,
      rules: vn30fRules,
    });
    expect(isBalanced(openFill.postings)).toBe(true);

    const closeFill = derivativesPolicy.fillPostings({
      accountId: USER,
      symbol: "F1",
      side: "sell",
      fill: { quantity: 1, price: FILL_CLOSE_PRICE },
      position: openFill.next,
      contract: CONTRACT,
      rules: vn30fRules,
    });
    expect(isBalanced(closeFill.postings)).toBe(true);

    const cashDelta = (postings: readonly { accountId: string; bucket: string; amount: number }[]) =>
      postings
        .filter((posting) => posting.accountId === USER && posting.bucket === "fut.cash")
        .reduce((sum, posting) => sum + posting.amount, 0);

    const finalCash = INITIAL_CASH + cashDelta(openFill.postings) + cashDelta(closeFill.postings);
    expect(finalCash).toBe(EXPECTED_FINAL_CASH);
  });
});

describe("derivativesPolicy openingPostings", () => {
  it("openingPostings credits fut.cash and debits sys.capital", () => {
    const postings = derivativesPolicy.openingPostings({
      accountId: USER,
      initialCash: INITIAL_CASH,
    });
    expect(isBalanced(postings)).toBe(true);
    expect(postings).toEqual([
      {
        accountId: SYSTEM_ACCOUNT_ID,
        bucket: "sys.capital",
        unit: CASH_UNIT,
        amount: -INITIAL_CASH,
        availableOn: null,
      },
      {
        accountId: USER,
        bucket: "fut.cash",
        unit: CASH_UNIT,
        amount: INITIAL_CASH,
        availableOn: null,
      },
    ]);
  });
});

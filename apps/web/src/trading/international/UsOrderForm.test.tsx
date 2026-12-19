import type { InternationalAccountDetail, Order, QuoteWithFreshness, TradingInfo } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { route } from "../../auth/test-utils";
import { renderTrading } from "../trading-test-utils";
import { UsOrderForm } from "./UsOrderForm";

const ACCOUNT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORDERS_PATH = `/accounts/${ACCOUNT_ID}/orders`;
const HTTP_UNPROCESSABLE = 422;

const AAPL_INFO: TradingInfo = {
  symbol: "AAPL.US",
  contractSymbol: "AAPL.US",
  kind: "stock",
  exchange: "NASDAQ",
  status: "listed",
  priceScale: 2,
  tradingDate: "2030-05-06",
  phase: "CONT",
  tradable: true,
  lastTradingDate: null,
  lotSize: 1,
  tickSizes: [{ minPrice: 100, tick: 1 }],
  limits: null,
  fees: { tradeFeeBps: 0, sellTaxBps: 0 },
  futures: null,
  us: { minTradablePrice: 100, mktHoldBps: 500, secFeeSellPerMillion: 0, refPrice: 33_865 },
};

const BASE_DETAIL: InternationalAccountDetail = {
  kind: "international",
  id: ACCOUNT_ID,
  status: "active",
  periodNo: 1,
  initialCash: 10_000_000,
  wallets: [
    { currency: "USD", available: 10_000_000, held: 0 },
    { currency: "EUR", available: 0, held: 0 },
    { currency: "GBP", available: 0, held: 0 },
    { currency: "JPY", available: 0, held: 0 },
  ],
  navUsdCents: 10_000_000,
  positions: [],
  marketStatus: "open",
  marketStatuses: { us: "open", xetra: "open", lse: "open", paris: "open", tse: "open" },
};

const DELAYED_QUOTE: QuoteWithFreshness = {
  v: 1,
  sym: "AAPL.US",
  ts: 1_763_620_200_000,
  px: 33_865,
  ref: 33_865,
  ceil: 0,
  floor: 0,
  open: 33_865,
  high: 33_865,
  low: 33_865,
  chg: 0,
  chgPct: 0,
  vol: 1000,
  bid: [],
  ask: [],
  session: "CONT",
  freshness: { class: "delayed", asOf: "2030-05-06T14:30:00.000Z" },
};

function makeUsOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    accountId: ACCOUNT_ID,
    clientOrderId: "us-1",
    symbol: "AAPL.US",
    requestedSymbol: "AAPL.US",
    side: "buy",
    type: "LO",
    quantity: 3,
    limitPrice: 33_865,
    filledQuantity: 0,
    status: "open",
    placedAt: "2030-05-06T14:35:00.000Z",
    eligibleFrom: "2030-05-06T14:35:00.000Z",
    tradingDate: "2030-05-06",
    ...overrides,
  };
}

const QTY_LABEL = "Khối lượng";
const PRICE_LABEL = "Giá (USD)";
const SUBMIT_LABEL = "Đặt lệnh";

afterEach(cleanup);

describe("UsOrderForm — order types & LO/MKT submission", () => {
  it("allows only LO and MKT, parses 338,65 -> 33865 and qty 3, and hides price input for MKT", async () => {
    let postedBody: unknown;
    renderTrading(
      <UsOrderForm accountId={ACCOUNT_ID} symbol="AAPL.US" info={AAPL_INFO} detail={BASE_DETAIL} quote={DELAYED_QUOTE} />,
      [
        route("POST", ORDERS_PATH, (options) => {
          postedBody = options?.body;
          return makeUsOrder();
        }),
      ],
    );

    expect(screen.queryByRole("button", { name: "ATO" })).toBeNull();
    expect(screen.queryByRole("button", { name: "ATC" })).toBeNull();
    expect(screen.queryByText(/Cắt lỗ \/ Chốt lời/)).toBeNull();

    fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText(PRICE_LABEL), { target: { value: "338,65" } });
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    await waitFor(() =>
      expect(postedBody).toMatchObject({
        symbol: "AAPL.US",
        side: "buy",
        type: "LO",
        quantity: 3,
        limitPrice: 33_865,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Thị trường" }));
    expect(screen.queryByLabelText(PRICE_LABEL)).toBeNull();
  });
});

describe("UsOrderForm — MKT orders", () => {
  it("submits MKT buy without limitPrice and checks MKT hold against USD balance via internationalPolicy", async () => {
    let postedBody: unknown;
    renderTrading(
      <UsOrderForm accountId={ACCOUNT_ID} symbol="AAPL.US" info={AAPL_INFO} detail={BASE_DETAIL} quote={DELAYED_QUOTE} />,
      [
        route("POST", ORDERS_PATH, (options) => {
          postedBody = options?.body;
          return makeUsOrder({ type: "MKT", limitPrice: null, quantity: 2 });
        }),
      ],
    );

    fireEvent.click(screen.getByRole("button", { name: "Thị trường" }));
    fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: "300" } });
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Số dư tiền khả dụng không đủ.");

    fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    await waitFor(() =>
      expect(postedBody).toMatchObject({
        symbol: "AAPL.US",
        side: "buy",
        type: "MKT",
        quantity: 2,
      }),
    );
    expect((postedBody as { limitPrice?: number }).limitPrice).toBeUndefined();
  });
});

describe("UsOrderForm — guards & errors", () => {
  it("blocks insufficient USD cash client-side using internationalPolicy.checkOrder", async () => {
    let postCalls = 0;
    const lowCashDetail: InternationalAccountDetail = {
      ...BASE_DETAIL,
      wallets: [{ currency: "USD", available: 1_000, held: 0 }, ...BASE_DETAIL.wallets.slice(1)],
    };
    renderTrading(
      <UsOrderForm accountId={ACCOUNT_ID} symbol="AAPL.US" info={AAPL_INFO} detail={lowCashDetail} quote={DELAYED_QUOTE} />,
      [
        route("POST", ORDERS_PATH, () => {
          postCalls += 1;
          return makeUsOrder();
        }),
      ],
    );

    fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText(PRICE_LABEL), { target: { value: "338,65" } });
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Số dư tiền khả dụng không đủ.");
    expect(postCalls).toBe(0);
  });

  it("blocks LO below minTradablePrice client-side without calling the server", async () => {
    let postCalls = 0;
    renderTrading(
      <UsOrderForm accountId={ACCOUNT_ID} symbol="AAPL.US" info={AAPL_INFO} detail={BASE_DETAIL} quote={DELAYED_QUOTE} />,
      [
        route("POST", ORDERS_PATH, () => {
          postCalls += 1;
          return makeUsOrder();
        }),
      ],
    );

    fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText(PRICE_LABEL), { target: { value: "0,50" } });
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/tối thiểu/i);
    expect(postCalls).toBe(0);
  });
});

describe("UsOrderForm — availability & server errors", () => {
  it("disables submit when marketStatus is degraded or freshness is lost", () => {
    const degradedDetail: InternationalAccountDetail = { ...BASE_DETAIL, marketStatus: "degraded" };
    renderTrading(
      <UsOrderForm accountId={ACCOUNT_ID} symbol="AAPL.US" info={AAPL_INFO} detail={degradedDetail} quote={DELAYED_QUOTE} />,
      [],
    );
    expect((screen.getByRole("button", { name: SUBMIT_LABEL }) as HTMLButtonElement).disabled).toBe(true);

    cleanup();
    const lostQuote: QuoteWithFreshness = {
      ...DELAYED_QUOTE,
      freshness: { class: "lost", asOf: "2030-05-06T14:30:00.000Z" },
    };
    renderTrading(
      <UsOrderForm accountId={ACCOUNT_ID} symbol="AAPL.US" info={AAPL_INFO} detail={BASE_DETAIL} quote={lostQuote} />,
      [],
    );
    expect((screen.getByRole("button", { name: SUBMIT_LABEL }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("renders server 422 error message in role=alert", async () => {
    renderTrading(
      <UsOrderForm accountId={ACCOUNT_ID} symbol="AAPL.US" info={AAPL_INFO} detail={BASE_DETAIL} quote={DELAYED_QUOTE} />,
      [
        route("POST", ORDERS_PATH, () => new ApiError({ status: HTTP_UNPROCESSABLE, code: "ORDER_INSTRUMENT_OUT_OF_BASKET" })),
      ],
    );

    fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText(PRICE_LABEL), { target: { value: "338,65" } });
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Mã này chưa thuộc rổ cổ phiếu được hỗ trợ giao dịch.");
  });
});

describe("UsOrderForm — huge inputs (D3)", () => {
  it("a quantity × price past a safe integer neither crashes the form nor posts; submit says cash is short", async () => {
    let postCalls = 0;
    renderTrading(
      <UsOrderForm accountId={ACCOUNT_ID} symbol="AAPL.US" info={AAPL_INFO} detail={BASE_DETAIL} quote={DELAYED_QUOTE} />,
      [
        route("POST", ORDERS_PATH, () => {
          postCalls += 1;
          return makeUsOrder();
        }),
      ],
    );

    fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: "1.000.000" } });
    fireEvent.change(screen.getByLabelText(PRICE_LABEL), { target: { value: "90.000.000.000,00" } });
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Số dư tiền khả dụng không đủ.");
    expect(postCalls).toBe(0);
  });
});

import type { InternationalAccountDetail, Order, TradingInfo } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { route } from "../../auth/test-utils";
import { formatMoney } from "../../format/money";
import { renderTrading } from "../trading-test-utils";
import { EuJpOrderForm } from "./EuJpOrderForm";

const ACCOUNT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORDERS_PATH = `/accounts/${ACCOUNT_ID}/orders`;
const QTY_LABEL = "Khối lượng";
const SUBMIT_LABEL = "Đặt lệnh";
const TSE_LOT = 100;
const TOYOTA_PRICE = 28_340; // 2 834,0 ¥ in tenths of a yen
const TOYOTA_VALUE_YEN = 283_400; // 100 x 2 834 ¥
const TOYOTA_FEE_YEN = 284; // ceil(0,1% of 283 400)
const VOD_QTY = 10;
const VOD_PRICE = 123_450; // 1 234,50 GBX in hundredths of a penny
const VOD_VALUE_PENCE = 12_345;
const VOD_STAMP_PENCE = 62; // ceil(0,5% of 12 345)

const CPG_VALUE_CENTS = 36_330; // 10 x 36,33 $

const BASE_INFO = {
  kind: "stock",
  status: "listed",
  tradingDate: "2030-05-07",
  phase: "CONT",
  tradable: true,
  lastTradingDate: null,
  limits: null,
  fees: { tradeFeeBps: 0, sellTaxBps: 0 },
  futures: null,
} as const;

const TOYOTA_INFO: TradingInfo = {
  ...BASE_INFO,
  symbol: "7203.T",
  contractSymbol: "7203.T",
  exchange: "TSE",
  priceScale: 1,
  lotSize: TSE_LOT,
  tickSizes: [{ minPrice: 10, tick: 10 }],
  international: {
    market: "tse",
    currency: "JPY",
    priceDivisor: 10,
    buyFeeBps: 10,
    sellFeeBps: 10,
    buyTaxBps: 0,
    mktHoldBps: 0,
    refPrice: TOYOTA_PRICE,
    band: { ceiling: 33_300, floor: 23_340 },
  },
};

const VOD_INFO: TradingInfo = {
  ...BASE_INFO,
  symbol: "VOD.L",
  contractSymbol: "VOD.L",
  exchange: "LSE",
  priceScale: 2,
  lotSize: 1,
  tickSizes: [{ minPrice: 1, tick: 1 }],
  international: {
    market: "lse",
    currency: "GBP",
    priceDivisor: 100,
    buyFeeBps: 0,
    sellFeeBps: 0,
    buyTaxBps: 50,
    mktHoldBps: 500,
    refPrice: VOD_PRICE,
    band: null,
  },
};

const LVMH_INFO: TradingInfo = {
  ...VOD_INFO,
  symbol: "MC.PA",
  contractSymbol: "MC.PA",
  exchange: "EPA",
  international: { ...VOD_INFO.international!, market: "paris", currency: "EUR", priceDivisor: 1, buyTaxBps: 40 },
};

const DETAIL: InternationalAccountDetail = {
  kind: "international",
  id: ACCOUNT_ID,
  status: "active",
  periodNo: 1,
  initialCash: 10_000_000,
  wallets: [
    { currency: "USD", available: 0, held: 0 },
    { currency: "EUR", available: 1_000_000, held: 0 },
    { currency: "GBP", available: 100_000, held: 0 },
    { currency: "JPY", available: 1_000_000, held: 0 },
  ],
  navUsdCents: 10_000_000,
  positions: [],
  marketStatus: "open",
  marketStatuses: { us: "open", xetra: "open", lse: "open", paris: "open", tse: "open" },
};

function placedOrder(overrides: Partial<Order>): Order {
  return {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    accountId: ACCOUNT_ID,
    clientOrderId: "intl-1",
    symbol: "7203.T",
    requestedSymbol: "7203.T",
    side: "buy",
    type: "LO",
    quantity: TSE_LOT,
    limitPrice: TOYOTA_PRICE,
    filledQuantity: 0,
    status: "open",
    placedAt: "2030-05-07T01:00:00.000Z",
    eligibleFrom: "2030-05-07T01:00:00.000Z",
    tradingDate: "2030-05-07",
    ...overrides,
  };
}

const text = (value: string): string => value.replaceAll(" ", " ");
const money = (amount: number, currency: "GBP" | "JPY" | "USD") => text(formatMoney(amount, currency));
const byText = (expected: string) => (_: string, element: Element | null) => text(element?.textContent ?? "") === expected;

afterEach(cleanup);

describe("EuJpOrderForm — TSE lots, yen and the daily band (BR-181, BR-190)", () => {
  it("shows the band, rejects 150 shares, and posts 100 at 2.834 with cost and fee in yen", async () => {
    let postedBody: unknown;
    renderTrading(
      <EuJpOrderForm accountId={ACCOUNT_ID} symbol="7203.T" info={TOYOTA_INFO} market={TOYOTA_INFO.international!} detail={DETAIL} quote={undefined} />,
      [route("POST", ORDERS_PATH, (options) => {
        postedBody = options?.body;
        return placedOrder({});
      })],
    );

    expect(screen.getByLabelText("Giá (¥)")).toBeTruthy();
    expect(screen.getByText("Trần 3.330,0 · Sàn 2.334,0")).toBeTruthy();

    fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: "150" } });
    fireEvent.change(screen.getByLabelText("Giá (¥)"), { target: { value: "2.834" } });
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));
    expect((await screen.findByRole("alert")).textContent).toBe("Khối lượng phải là bội số của 100.");

    fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: "100" } });
    expect(screen.getByText(byText(money(TOYOTA_VALUE_YEN, "JPY")))).toBeTruthy();
    expect(screen.getByText(byText(money(TOYOTA_FEE_YEN, "JPY")))).toBeTruthy();
    expect(screen.getByText(byText(money(TOYOTA_VALUE_YEN + TOYOTA_FEE_YEN, "JPY")))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));
    await waitFor(() => expect(postedBody).toMatchObject({ symbol: "7203.T", type: "LO", quantity: TSE_LOT, limitPrice: TOYOTA_PRICE }));
  });

  it("rejects a limit above the ceiling before posting", async () => {
    renderTrading(
      <EuJpOrderForm accountId={ACCOUNT_ID} symbol="7203.T" info={TOYOTA_INFO} market={TOYOTA_INFO.international!} detail={DETAIL} quote={undefined} />,
      [],
    );
    fireEvent.change(screen.getByLabelText("Giá (¥)"), { target: { value: "3.400" } });
    fireEvent.click(screen.getByRole("button", { name: SUBMIT_LABEL }));
    expect((await screen.findByRole("alert")).textContent).toBe("Giá phải nằm trong biên độ 2.334,0 – 3.330,0.");
  });

  it("blocks submit while TSE is degraded and names the market", () => {
    const degraded = { ...DETAIL, marketStatuses: { ...DETAIL.marketStatuses, tse: "degraded" as const } };
    renderTrading(
      <EuJpOrderForm accountId={ACCOUNT_ID} symbol="7203.T" info={TOYOTA_INFO} market={TOYOTA_INFO.international!} detail={degraded} quote={undefined} />,
      [],
    );
    expect(screen.getByText("Thị trường Nhật (TSE) tạm ngừng nhận lệnh mới.")).toBeTruthy();
    expect((screen.getByRole("button", { name: SUBMIT_LABEL }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("EuJpOrderForm — LSE pence and Paris FTT (E3)", () => {
  it("prices VOD in GBX and adds 0,5% stamp duty in pence", () => {
    renderTrading(
      <EuJpOrderForm accountId={ACCOUNT_ID} symbol="VOD.L" info={VOD_INFO} market={VOD_INFO.international!} detail={DETAIL} quote={undefined} />,
      [],
    );
    fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: String(VOD_QTY) } });
    fireEvent.change(screen.getByLabelText("Giá (GBX)"), { target: { value: "1.234,50" } });

    expect(screen.getByText("Thuế tem 0,5%")).toBeTruthy();
    expect(screen.getByText(byText(money(VOD_VALUE_PENCE, "GBP")))).toBeTruthy();
    expect(screen.getByText(byText(money(VOD_STAMP_PENCE, "GBP")))).toBeTruthy();
    expect(screen.getByText(byText(money(VOD_VALUE_PENCE + VOD_STAMP_PENCE, "GBP")))).toBeTruthy();
  });

  it("prices an LSE line that trades in USD in dollars, not pence", () => {
    const info: TradingInfo = {
      ...VOD_INFO, symbol: "CPG.L", contractSymbol: "CPG.L",
      international: { ...VOD_INFO.international!, currency: "USD", priceDivisor: 1, refPrice: 3_633 },
    };
    renderTrading(
      <EuJpOrderForm accountId={ACCOUNT_ID} symbol="CPG.L" info={info} market={info.international!} detail={DETAIL} quote={undefined} />,
      [],
    );
    fireEvent.change(screen.getByLabelText(QTY_LABEL), { target: { value: String(VOD_QTY) } });
    fireEvent.change(screen.getByLabelText("Giá (USD)"), { target: { value: "36,33" } });
    expect(screen.getByText(byText(money(CPG_VALUE_CENTS, "USD")))).toBeTruthy();
  });

  it("labels the Paris buy tax as FTT and shows Euronext Paris", () => {
    renderTrading(
      <EuJpOrderForm accountId={ACCOUNT_ID} symbol="MC.PA" info={LVMH_INFO} market={LVMH_INFO.international!} detail={DETAIL} quote={undefined} />,
      [],
    );
    fireEvent.change(screen.getByLabelText("Giá (€)"), { target: { value: "700,10" } });
    expect(screen.getByText("Thuế FTT 0,4%")).toBeTruthy();
    expect(screen.getByText(/Euronext Paris · Khả dụng/u)).toBeTruthy();
  });
});

describe("EuJpOrderForm outside the session", () => {
  it("blocks the order and says the market is closed", () => {
    const closed = { ...DETAIL, marketStatuses: { ...DETAIL.marketStatuses, lse: "closed" as const } };
    renderTrading(
      <EuJpOrderForm accountId={ACCOUNT_ID} symbol="VOD.L" info={VOD_INFO} market={VOD_INFO.international!} detail={closed} quote={undefined} />,
      [],
    );
    expect(screen.getByText("Thị trường đóng cửa")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: SUBMIT_LABEL }).disabled).toBe(true);
  });
});

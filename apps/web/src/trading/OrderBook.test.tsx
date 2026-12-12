import type { TradingInfo } from "@gemtrade/contracts";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { route } from "../auth/test-utils";
import { OrderBook } from "./OrderBook";
import { ACCOUNT_ID, makeOrder, renderTrading } from "./trading-test-utils";

const CONTRACT_INFO: TradingInfo = {
  symbol: "41I1GC000",
  contractSymbol: "41I1GC000",
  kind: "future",
  exchange: "HNX",
  status: "listed",
  priceScale: 1,
  tradingDate: "2030-01-07",
  phase: "CONT",
  tradable: true,
  lastTradingDate: "2030-01-17",
  lotSize: 1,
  tickSizes: [{ minPrice: 0, tick: 1 }],
  limits: { ref: 13_000, ceil: 13_910, floor: 12_090 },
  fees: null,
  futures: { vndPerPriceUnit: 10_000, initialMarginBps: 1_700, feePerContract: 20_000, taxBps: 5 },
};

afterEach(cleanup);

describe("OrderBook", () => {
  it("shows the placed time in Vietnam time, not UTC", () => {
    renderTrading(
      <OrderBook accountId={ACCOUNT_ID} accountKind="base" orders={[makeOrder({ placedAt: "2030-01-07T03:05:00.000Z" })]} canCancel />,
      [],
    );
    expect(screen.getByText("10:05:00")).toBeTruthy();
    expect(screen.getByText("44.500")).toBeTruthy();
  });

  it("shows a futures limit price in points using the contract's price scale", async () => {
    const order = makeOrder({ symbol: "41I1GC000", requestedSymbol: "VN30F1M", limitPrice: 13_000, quantity: 1 });
    renderTrading(<OrderBook accountId={ACCOUNT_ID} accountKind="derivatives" orders={[order]} canCancel />, [
      route("GET", "/instruments/41I1GC000/trading-info", () => CONTRACT_INFO),
    ]);
    await waitFor(() => expect(screen.getByText("1.300,0")).toBeTruthy());
    expect(screen.getByText("VN30F1M → 41I1GC000")).toBeTruthy();
  });

  it("formats placedAt in America/New_York across the 2027-03-14 DST change", () => {
    renderTrading(
      <OrderBook
        accountId={ACCOUNT_ID}
        accountKind="base"
        timeZone="America/New_York"
        orders={[
          makeOrder({ id: "ord-est", placedAt: "2027-03-14T06:59:00.000Z" }),
          makeOrder({ id: "ord-edt", placedAt: "2027-03-14T07:01:00.000Z" }),
        ]}
        canCancel
      />,
      [],
    );
    expect(screen.getByText("01:59:00")).toBeTruthy();
    expect(screen.getByText("03:01:00")).toBeTruthy();
  });
});

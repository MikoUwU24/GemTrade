import {
  accountDetailSchema,
  accountResetResponseSchema,
  accountsResponseSchema,
  chartOverlaySchema,
  fxOrderListResponseSchema,
  fxOrderSchema,
  fxRatesResponseSchema,
  openInternationalAccountResponseSchema,
  orderSchema,
  ordersResponseSchema,
  tradingInfoSchema,
  type AccountDetail,
  type AccountSummary,
  type ChartOverlay,
  type FxOrder,
  type FxOrderCreate,
  type FxRatesResponse,
  type InternationalAccount,
  type Order,
  type OrderPlaceBody,
  type OrderReplaceBody,
  type TradingInfo,
} from "@gemtrade/contracts";
import { useMemo } from "react";
import type { ApiClient } from "../api/client";
import { useApi } from "../api/context";

export interface TradingApi {
  listAccounts(): Promise<AccountSummary[]>;
  getAccount(id: string): Promise<AccountDetail>;
  listOrders(input: { readonly accountId: string; readonly tradingDate?: string }): Promise<Order[]>;
  placeOrder(input: { readonly accountId: string; readonly body: OrderPlaceBody }): Promise<Order>;
  cancelOrder(input: { readonly accountId: string; readonly orderId: string }): Promise<Order>;
  resetAccount(accountId: string): Promise<AccountSummary>;
  getTradingInfo(symbol: string): Promise<TradingInfo>;
  getChartOverlay(input: { readonly accountId: string; readonly symbol: string }): Promise<ChartOverlay>;
  replaceOrder(input: { readonly accountId: string; readonly orderId: string; readonly body: OrderReplaceBody }): Promise<Order>;
  openInternationalAccount(): Promise<InternationalAccount>;
  listFxOrders(): Promise<FxOrder[]>;
  placeFxOrder(body: FxOrderCreate): Promise<FxOrder>;
  cancelFxOrder(orderId: string): Promise<FxOrder>;
  getFxRates(): Promise<FxRatesResponse>;
}

export function replacementBody(limitPrice: number): OrderReplaceBody {
  return { limitPrice, clientOrderId: crypto.randomUUID() };
}

export function createTradingApi(client: ApiClient): TradingApi {
  return {
    listAccounts: async () =>
      accountsResponseSchema.parse(await client.send("GET", "/accounts")).accounts,
    getAccount: async (id) =>
      accountDetailSchema.parse(await client.send("GET", `/accounts/${encodeURIComponent(id)}`)),
    listOrders: async ({ accountId, tradingDate }) => {
      const query = tradingDate ? `?tradingDate=${encodeURIComponent(tradingDate)}` : "";
      return ordersResponseSchema.parse(
        await client.send("GET", `/accounts/${encodeURIComponent(accountId)}/orders${query}`),
      ).orders;
    },
    placeOrder: async ({ accountId, body }) =>
      orderSchema.parse(
        await client.send("POST", `/accounts/${encodeURIComponent(accountId)}/orders`, { body }),
      ),
    cancelOrder: async ({ accountId, orderId }) =>
      orderSchema.parse(
        await client.send(
          "POST",
          `/accounts/${encodeURIComponent(accountId)}/orders/${encodeURIComponent(orderId)}/cancel`,
        ),
      ),
    resetAccount: async (accountId) =>
      accountResetResponseSchema.parse(
        await client.send("POST", `/accounts/${encodeURIComponent(accountId)}/reset`),
      ).account,
    getTradingInfo: async (symbol) =>
      tradingInfoSchema.parse(
        await client.send("GET", `/instruments/${encodeURIComponent(symbol)}/trading-info`),
      ),
    getChartOverlay: async ({ accountId, symbol }) =>
      chartOverlaySchema.parse(await client.send("GET", `/accounts/${encodeURIComponent(accountId)}/chart-overlay?symbol=${encodeURIComponent(symbol)}`)),
    replaceOrder: async ({ accountId, orderId, body }) =>
      orderSchema.parse(await client.send("POST", `/accounts/${encodeURIComponent(accountId)}/orders/${encodeURIComponent(orderId)}/replace`, { body })),
    openInternationalAccount: async () =>
      openInternationalAccountResponseSchema.parse(
        await client.send("POST", "/trading/accounts/international"),
      ).account,
    listFxOrders: async () =>
      fxOrderListResponseSchema.parse(await client.send("GET", "/trading/fx-orders")).orders,
    placeFxOrder: async (body) =>
      fxOrderSchema.parse(await client.send("POST", "/trading/fx-orders", { body })),
    cancelFxOrder: async (orderId) =>
      fxOrderSchema.parse(await client.send("DELETE", `/trading/fx-orders/${encodeURIComponent(orderId)}`)),
    getFxRates: async () =>
      fxRatesResponseSchema.parse(await client.send("GET", "/trading/fx-rates")),
  };
}

export function useTradingApi(): TradingApi {
  const client = useApi();
  return useMemo(() => createTradingApi(client), [client]);
}

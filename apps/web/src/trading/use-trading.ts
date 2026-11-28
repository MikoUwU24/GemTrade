import type { AccountKind, OrderPlaceBody } from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { messageForError } from "../auth/error-messages";
import { useToast } from "../components/Toaster";
import { useRealtime } from "../realtime/RealtimeProvider";
import { useTradingApi } from "./trading-api";

export const TRADING_QUERY_KEYS = {
  all: ["trading"],
  accounts: ["trading", "accounts"],
  account: (id: string) => ["trading", "account", id],
  orders: (id: string) => ["trading", "orders", id],
  info: (symbol: string) => ["trading", "info", symbol],
} as const;

export function useAccounts() {
  const api = useTradingApi();
  return useQuery({
    queryKey: TRADING_QUERY_KEYS.accounts,
    queryFn: api.listAccounts,
  });
}

export function useActiveAccount(kind: AccountKind) {
  const query = useAccounts();
  const active = query.data?.find((account) => account.kind === kind && account.status === "active");
  return { ...query, account: active };
}

export function useAccountDetail(accountId: string | undefined) {
  const api = useTradingApi();
  return useQuery({
    queryKey: TRADING_QUERY_KEYS.account(accountId ?? ""),
    queryFn: () => api.getAccount(accountId!),
    enabled: Boolean(accountId),
  });
}

export function useOrders(accountId: string | undefined, tradingDate?: string) {
  const api = useTradingApi();
  return useQuery({
    queryKey: [...TRADING_QUERY_KEYS.orders(accountId ?? ""), tradingDate ?? ""],
    queryFn: () => api.listOrders({ accountId: accountId!, tradingDate }),
    enabled: Boolean(accountId),
  });
}

export function useTradingInfo(symbol: string | undefined) {
  const api = useTradingApi();
  return useQuery({
    queryKey: TRADING_QUERY_KEYS.info(symbol ?? ""),
    queryFn: () => api.getTradingInfo(symbol!),
    enabled: Boolean(symbol),
  });
}

export function usePlaceOrder(accountId: string) {
  const api = useTradingApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: OrderPlaceBody) => api.placeOrder({ accountId, body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.all }),
  });
}

export function useCancelOrder(accountId: string) {
  const api = useTradingApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (orderId: string) => api.cancelOrder({ accountId, orderId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.all }),
    onError: (error) => toast(messageForError(error)),
  });
}

export function useResetAccount(accountId: string) {
  const api = useTradingApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: () => api.resetAccount(accountId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.all }),
    onError: (error) => toast(messageForError(error)),
  });
}

export function useOrderEvents(userId: string | undefined): void {
  const queryClient = useQueryClient();
  const { client } = useRealtime();
  useEffect(() => {
    if (!client || !userId) return;
    const unsubChannel = client.subscribe([`user:${userId}`]);
    const unsubEvent = client.onEvent("order_changed", () => {
      void queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.all });
    });
    const unsubReconnect = client.onReconnect(() => {
      void queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.all });
    });
    return () => {
      unsubChannel();
      unsubEvent();
      unsubReconnect();
    };
  }, [client, queryClient, userId]);
}

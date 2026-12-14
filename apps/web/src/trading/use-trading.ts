import type {
  AccountDetail,
  ConditionalOrderCreateBody,
  ConditionalReplaceBody,
  FxOrderCreate,
  OrderPlaceBody,
  OrderReplaceBody,
  TradingInfo,
} from "@gemtrade/contracts";
import { phaseRejection } from "@gemtrade/trading-core";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { messageForError } from "../auth/error-messages";
import { useToast } from "../components/Toaster";
import { useRealtime } from "../realtime/RealtimeProvider";
import { useConditionalApi } from "./conditional-api";
import { useTradingApi } from "./trading-api";

const TRADING_QUERY_KEYS = {
  all: ["trading"],
  accounts: ["trading", "accounts"],
  accountRoot: ["trading", "account"],
  ordersRoot: ["trading", "orders"],
  account: (id: string) => ["trading", "account", id],
  orders: (id: string) => ["trading", "orders", id],
  infoRoot: ["trading", "info"],
  info: (symbol: string) => ["trading", "info", symbol],
  conditionalRoot: ["trading", "conditional"],
  conditional: (id: string) => ["trading", "conditional", id],
  fxOrders: ["trading", "fx-orders"],
  fxRates: ["trading", "fx-rates"],
} as const;
const OVERLAY_QUERY_KEY = ["chart-overlay"] as const;

function invalidateAfterTradingWrite(queryClient: QueryClient, tradingKey: readonly string[]) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: tradingKey }),
    queryClient.invalidateQueries({ queryKey: OVERLAY_QUERY_KEY }),
  ]);
}

export function useAccounts(enabled = true) {
  const api = useTradingApi();
  return useQuery({
    queryKey: TRADING_QUERY_KEYS.accounts,
    queryFn: api.listAccounts,
    enabled,
  });
}

/**
 * The international detail carries `marketStatus` (degraded gate and banner); nothing pushes its
 * changes to the page, so poll it while it is shown (D2). Base and derivatives details do not poll.
 */
const INTERNATIONAL_DETAIL_REFETCH_MS = 60_000;

function accountDetailRefetchInterval(query: {
  readonly state: { readonly data?: AccountDetail };
}): number | false {
  return query.state.data?.kind === "international" ? INTERNATIONAL_DETAIL_REFETCH_MS : false;
}

export function useAccountDetail(accountId: string | undefined) {
  const api = useTradingApi();
  return useQuery({
    queryKey: TRADING_QUERY_KEYS.account(accountId ?? ""),
    queryFn: () => api.getAccount(accountId!),
    enabled: Boolean(accountId),
    refetchInterval: accountDetailRefetchInterval,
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

// Only the HOSE board session reaches the socket; HNX and derivatives switch phase at
// other times (VN30F opens at 08:45), so a closed ticket also re-polls the server phase.
const CLOSED_PHASE_REFETCH_MS = 60_000;

export function tradingInfoRefetchInterval(query: { readonly state: { readonly data?: TradingInfo } }): number | false {
  const phase = query.state.data?.phase;
  return phase !== undefined && phaseRejection(phase, "LO") === "ORDER_SESSION_CLOSED"
    ? CLOSED_PHASE_REFETCH_MS
    : false;
}

/** The trading-info phase gates the ticket; refetch it whenever the live session moves. */
function useTradingInfoSessionRefresh(): void {
  const queryClient = useQueryClient();
  const { client, store } = useRealtime();
  useEffect(() => {
    let lastPhase = store.getSession().phase;
    const invalidateInfo = () => {
      void queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.infoRoot });
    };
    const unsubSession = store.subscribeSession(() => {
      const { phase } = store.getSession();
      if (phase === lastPhase) return;
      lastPhase = phase;
      invalidateInfo();
    });
    const unsubReconnect = client?.onReconnect(invalidateInfo);
    return () => {
      unsubSession();
      unsubReconnect?.();
    };
  }, [client, queryClient, store]);
}

export function useTradingInfo(symbol: string | undefined) {
  const api = useTradingApi();
  useTradingInfoSessionRefresh();
  return useQuery({
    queryKey: TRADING_QUERY_KEYS.info(symbol ?? ""),
    queryFn: () => api.getTradingInfo(symbol!),
    enabled: Boolean(symbol),
    refetchInterval: tradingInfoRefetchInterval,
  });
}

export function usePlaceOrder(accountId: string) {
  const api = useTradingApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: OrderPlaceBody) => api.placeOrder({ accountId, body }),
    onSuccess: () => invalidateAfterTradingWrite(queryClient, TRADING_QUERY_KEYS.all),
  });
}

export function useCancelOrder(accountId: string) {
  const api = useTradingApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (orderId: string) => api.cancelOrder({ accountId, orderId }),
    onSuccess: () => invalidateAfterTradingWrite(queryClient, TRADING_QUERY_KEYS.all),
    onError: (error) => toast(messageForError(error)),
  });
}

export function useReplaceOrder(accountId: string) {
  const api = useTradingApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId, body }: { readonly orderId: string; readonly body: OrderReplaceBody }) => api.replaceOrder({ accountId, orderId, body }),
    onSuccess: () => invalidateAfterTradingWrite(queryClient, TRADING_QUERY_KEYS.all),
  });
}

export function useConditionalOrders(accountId: string | undefined) {
  const api = useConditionalApi();
  return useQuery({
    queryKey: TRADING_QUERY_KEYS.conditional(accountId ?? ""),
    queryFn: () => api.list(accountId!),
    enabled: Boolean(accountId),
  });
}

export function useCreateConditionalOrder(accountId: string) {
  const api = useConditionalApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ConditionalOrderCreateBody) => api.create({ accountId, body }),
    onSuccess: () => invalidateAfterTradingWrite(queryClient, TRADING_QUERY_KEYS.conditionalRoot),
  });
}

export function useCancelConditionalOrder(accountId: string) {
  const api = useConditionalApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (conditionalOrderId: string) => api.cancel({ accountId, conditionalOrderId }),
    onSuccess: () => invalidateAfterTradingWrite(queryClient, TRADING_QUERY_KEYS.conditionalRoot),
    onError: (error) => toast(messageForError(error)),
  });
}

export function useReplaceConditional(accountId: string) {
  const api = useConditionalApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ conditionalOrderId, body }: { readonly conditionalOrderId: string; readonly body: ConditionalReplaceBody }) =>
      api.replace({ accountId, conditionalOrderId, body }),
    onSuccess: () => invalidateAfterTradingWrite(queryClient, TRADING_QUERY_KEYS.conditionalRoot),
  });
}

export function useResetAccount(accountId: string) {
  const api = useTradingApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: () => api.resetAccount(accountId),
    onSuccess: () => invalidateAfterTradingWrite(queryClient, TRADING_QUERY_KEYS.all),
    onError: (error) => toast(messageForError(error)),
  });
}

export function useOpenInternationalAccount() {
  const api = useTradingApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.openInternationalAccount(),
    onSuccess: () => invalidateAfterTradingWrite(queryClient, TRADING_QUERY_KEYS.all),
  });
}

export function useFxOrders(enabled = true) {
  const api = useTradingApi();
  return useQuery({
    queryKey: TRADING_QUERY_KEYS.fxOrders,
    queryFn: api.listFxOrders,
    enabled,
  });
}

export function useFxRates(enabled = true) {
  const api = useTradingApi();
  return useQuery({
    queryKey: TRADING_QUERY_KEYS.fxRates,
    queryFn: api.getFxRates,
    enabled,
  });
}

export function usePlaceFxOrder() {
  const api = useTradingApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: FxOrderCreate) => api.placeFxOrder(body),
    onSuccess: () => invalidateAfterTradingWrite(queryClient, TRADING_QUERY_KEYS.all),
  });
}

export function useCancelFxOrder() {
  const api = useTradingApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (orderId: string) => api.cancelFxOrder(orderId),
    onSuccess: () => invalidateAfterTradingWrite(queryClient, TRADING_QUERY_KEYS.all),
  });
}

export function useOrderEvents(userId: string | undefined): void {
  const queryClient = useQueryClient();
  const { client } = useRealtime();
  useEffect(() => {
    if (!client || !userId) return;
    const unsubChannel = client.subscribe([`user:${userId}`]);
    const invalidateUserTrading = () => {
      void queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.accounts });
      void queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.accountRoot });
      void queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.ordersRoot });
      void queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.conditionalRoot });
    };
    // A rejected conditional only produces a notification (no order), so refresh on both.
    const invalidateConditional = () => {
      void queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.conditionalRoot });
    };
    // An FX fill or expiry moves wallet balances and ends the pending FX order (BR-189).
    const invalidateFx = () => {
      void queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.fxOrders });
      void queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.accountRoot });
      void queryClient.invalidateQueries({ queryKey: TRADING_QUERY_KEYS.accounts });
    };
    const unsubEvent = client.onEvent("order_changed", invalidateUserTrading);
    const unsubFx = client.onEvent("fx_order_changed", invalidateFx);
    const unsubNotification = client.onEvent("notification", invalidateConditional);
    const unsubReconnect = client.onReconnect(invalidateUserTrading);
    return () => {
      unsubChannel();
      unsubEvent();
      unsubFx();
      unsubNotification();
      unsubReconnect();
    };
  }, [client, queryClient, userId]);
}

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it } from "vitest";

import { createFakeClient, route } from "../auth/test-utils";
import { ApiProvider } from "../api/context";
import { ToastProvider } from "../components/Toaster";
import { ACCOUNT_ID, makeOrder } from "./trading-test-utils";
import { useCancelOrder, useReplaceOrder } from "./use-trading";

const ORDER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OVERLAY_KEY = ["chart-overlay", "user", ACCOUNT_ID, "FPT"];
const ROOT = `/accounts/${ACCOUNT_ID}/orders/${ORDER_ID}`;

it.each(["cancel", "replace"] as const)("invalidates chart lines after a local %s even without a socket", async (action) => {
  const path = `${ROOT}/${action}`;
  const fake = createFakeClient([route("POST", path, () => makeOrder())]);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(OVERLAY_KEY, { pendingOrders: [makeOrder()] });
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <ApiProvider client={fake.client}><QueryClientProvider client={queryClient}><ToastProvider>{children}</ToastProvider></QueryClientProvider></ApiProvider>
  );
  const { result } = renderHook(() => ({ cancel: useCancelOrder(ACCOUNT_ID), replace: useReplaceOrder(ACCOUNT_ID) }), { wrapper });
  await act(async () => {
    if (action === "cancel") await result.current.cancel.mutateAsync(ORDER_ID);
    else await result.current.replace.mutateAsync({ orderId: ORDER_ID, body: { limitPrice: 44_600, clientOrderId: "new-id" } });
  });
  expect(queryClient.getQueryState(OVERLAY_KEY)?.isInvalidated).toBe(true);
});

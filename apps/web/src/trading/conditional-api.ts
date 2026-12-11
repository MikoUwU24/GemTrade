import {
  conditionalOrderSchema,
  conditionalOrdersResponseSchema,
  type ConditionalReplaceBody,
  type ConditionalOrder,
  type ConditionalOrderCreateBody,
} from "@gemtrade/contracts";
import { useMemo } from "react";
import type { ApiClient } from "../api/client";
import { useApi } from "../api/context";

export interface ConditionalApi {
  list(accountId: string): Promise<ConditionalOrder[]>;
  create(input: { readonly accountId: string; readonly body: ConditionalOrderCreateBody }): Promise<ConditionalOrder[]>;
  cancel(input: { readonly accountId: string; readonly conditionalOrderId: string }): Promise<ConditionalOrder>;
  replace(input: { readonly accountId: string; readonly conditionalOrderId: string; readonly body: ConditionalReplaceBody }): Promise<ConditionalOrder>;
}

function basePath(accountId: string): string {
  return `/accounts/${encodeURIComponent(accountId)}/conditional-orders`;
}

function createConditionalApi(client: ApiClient): ConditionalApi {
  return {
    list: async (accountId) =>
      conditionalOrdersResponseSchema.parse(await client.send("GET", basePath(accountId))).conditionalOrders,
    create: async ({ accountId, body }) =>
      conditionalOrdersResponseSchema.parse(await client.send("POST", basePath(accountId), { body })).conditionalOrders,
    cancel: async ({ accountId, conditionalOrderId }) =>
      conditionalOrderSchema.parse(
        await client.send("DELETE", `${basePath(accountId)}/${encodeURIComponent(conditionalOrderId)}`),
      ),
    replace: async ({ accountId, conditionalOrderId, body }) =>
      conditionalOrderSchema.parse(await client.send("POST", `${basePath(accountId)}/${encodeURIComponent(conditionalOrderId)}/replace`, { body })),
  };
}

export function useConditionalApi(): ConditionalApi {
  const client = useApi();
  return useMemo(() => createConditionalApi(client), [client]);
}

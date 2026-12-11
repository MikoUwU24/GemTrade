import { expect, it } from "vitest";

import { createFakeClient, route } from "../auth/test-utils";
import { ACCOUNT_ID, makeOrder } from "./trading-test-utils";
import { createTradingApi, replacementBody } from "./trading-api";

const ORDER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const REPLACE_PATH = `/accounts/${ACCOUNT_ID}/orders/${ORDER_ID}/replace`;
const NEW_PRICE = 44_600;

it("POSTs a replacement with the actual route/body and generates a new client id each confirmation", async () => {
  const fake = createFakeClient([route("POST", REPLACE_PATH, () => makeOrder({ limitPrice: NEW_PRICE }))]);
  const api = createTradingApi(fake.client);
  const first = replacementBody(NEW_PRICE);
  const second = replacementBody(NEW_PRICE);
  expect(first.clientOrderId).not.toBe(second.clientOrderId);
  await api.replaceOrder({ accountId: ACCOUNT_ID, orderId: ORDER_ID, body: first });
  expect(fake.send).toHaveBeenCalledExactlyOnceWith("POST", REPLACE_PATH, { body: first });
});

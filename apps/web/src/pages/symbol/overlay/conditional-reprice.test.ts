import { expect, it } from "vitest";

import { conditionalReplaceBody } from "./conditional-reprice";
const NEW_TRIGGER = 44_500;

it("reports a vanished conditional order instead of silently closing the confirmation", () => {
  expect(() => conditionalReplaceBody(undefined, "gone", NEW_TRIGGER)).toThrowError("CONDITIONAL_NOT_ACTIVE");
});

it("moves the LO limit by the same price delta as its trigger", () => {
  const overlay = {
    conditionalOrders: [{ id: "stop", triggerPrice: 44_000, limitPrice: 43_900 }],
  } as never;
  expect(conditionalReplaceBody(overlay, "stop", NEW_TRIGGER)).toEqual({ triggerPrice: NEW_TRIGGER, limitPrice: 44_400 });
});

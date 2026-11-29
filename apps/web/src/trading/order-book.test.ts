import { describe, expect, it } from "vitest";
import { groupOrdersByTab, orderSymbolLabel } from "./order-book";
import { makeOrder } from "./trading-test-utils";

describe("order-book helpers", () => {
  it("groups by tab and keeps partially filled orders under Chờ khớp", () => {
    const open = makeOrder({ id: "00000000-0000-4000-8000-000000000001", status: "open", placedAt: "2030-01-07T02:20:00.000Z" });
    const partial = makeOrder({ id: "00000000-0000-4000-8000-000000000002", status: "partially_filled", filledQuantity: 50, placedAt: "2030-01-07T02:25:00.000Z" });
    const filled = makeOrder({ id: "00000000-0000-4000-8000-000000000003", status: "filled", filledQuantity: 100 });
    const cancelled = makeOrder({ id: "00000000-0000-4000-8000-000000000004", status: "cancelled" });
    const expired = makeOrder({ id: "00000000-0000-4000-8000-000000000005", status: "expired" });

    const grouped = groupOrdersByTab([open, partial, filled, cancelled, expired]);
    expect(grouped.open.map((order) => order.id)).toEqual([partial.id, open.id]);
    expect(grouped.filled).toEqual([filled]);
    expect(grouped.cancelled).toEqual([cancelled]);
    expect(grouped.expired).toEqual([expired]);
  });

  it("orderSymbolLabel shows the alias and the real contract", () => {
    const aliasOrder = makeOrder({ symbol: "41I1GC000", requestedSymbol: "VN30F1M" });
    const stockOrder = makeOrder({ symbol: "FPT", requestedSymbol: "FPT" });
    expect(orderSymbolLabel(aliasOrder)).toBe("VN30F1M → 41I1GC000");
    expect(orderSymbolLabel(stockOrder)).toBe("FPT");
  });
});

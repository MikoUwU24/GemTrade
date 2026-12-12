import { timeframeSchema, type Timeframe } from "@gemtrade/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useMe } from "../../auth/use-me";
import { useShortcuts, type PageShortcutHandlers } from "../../shortcuts/shortcut-context";

/** Spec §6.1 on the symbol page: 1–7 switch the timeframe; B/S open the order ticket when signed in. */
export function useSymbolShortcuts(symbol: string, setTimeframe: (next: Timeframe) => unknown): void {
  const shortcuts = useShortcuts();
  const navigate = useNavigate();
  const { me } = useMe();
  const signedIn = me !== null;
  useEffect(() => {
    if (shortcuts === null) return undefined;
    const ticket = (side: "buy" | "sell") => () => void navigate({ to: "/trade", search: { symbol, side } });
    const handlers: PageShortcutHandlers = {
      timeframe: (value) => {
        const parsed = timeframeSchema.safeParse(value);
        if (parsed.success) void setTimeframe(parsed.data);
      },
      ...(signedIn ? { buy: ticket("buy"), sell: ticket("sell") } : {}),
    };
    return shortcuts.registerPageShortcuts(handlers);
  }, [navigate, setTimeframe, shortcuts, signedIn, symbol]);
}

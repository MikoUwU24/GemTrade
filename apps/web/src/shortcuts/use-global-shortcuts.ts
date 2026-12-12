import { useEffect } from "react";
import { isInDialog, isTyping } from "./is-typing";
import type { ShortcutContextValue } from "./shortcut-context";
import { TIMEFRAME_KEYS } from "./shortcut-map";

const LETTER = /^[a-z]$/i;
const BUY_KEY = "b";
const SELL_KEY = "s";
const HELP_KEY = "?";

type Dispatcher = Pick<ShortcutContextValue, "pageHandlers" | "openSearch" | "setHelpOpen">;

/** Returns true when the key was handled. Page handlers win over search for B/S and digits. */
function dispatchKey(key: string, shortcuts: Dispatcher): boolean {
  const page = shortcuts.pageHandlers();
  if (key === HELP_KEY) {
    shortcuts.setHelpOpen(true);
    return true;
  }
  const timeframe = TIMEFRAME_KEYS[key];
  if (timeframe !== undefined && page.timeframe) {
    page.timeframe(timeframe);
    return true;
  }
  const lower = key.toLowerCase();
  const ticket = { [BUY_KEY]: page.buy, [SELL_KEY]: page.sell }[lower];
  if (ticket) {
    ticket();
    return true;
  }
  if (!LETTER.test(key)) return false;
  shortcuts.openSearch(key.toUpperCase());
  return true;
}

/** F-28 single-key shortcuts (spec §6.1); ignored while typing, inside or behind a dialog, or with Ctrl/Meta/Alt. */
export function useGlobalShortcuts(shortcuts: Dispatcher | null): void {
  useEffect(() => {
    if (shortcuts === null) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target) || isInDialog(event.target)) return;
      if (dispatchKey(event.key, shortcuts)) event.preventDefault();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [shortcuts]);
}

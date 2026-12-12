import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

export type PageShortcut = "timeframe" | "buy" | "sell";
export type PageShortcutHandlers = Partial<Record<PageShortcut, (argument?: string) => void>>;

export interface ShortcutContextValue {
  /** The symbol page registers its timeframe and order-ticket handlers; the returned function unregisters them. */
  readonly registerPageShortcuts: (handlers: PageShortcutHandlers) => () => void;
  /** The header search registers how to open itself with an initial query. */
  readonly registerSearch: (open: (initialQuery: string) => void) => () => void;
  readonly pageHandlers: () => PageShortcutHandlers;
  readonly openSearch: (initialQuery: string) => void;
  readonly helpOpen: boolean;
  readonly setHelpOpen: (open: boolean) => void;
}

const ShortcutContext = createContext<ShortcutContextValue | null>(null);
const NO_HANDLERS: PageShortcutHandlers = {};

export function ShortcutProvider({ children }: { readonly children: ReactNode }) {
  const page = useRef<PageShortcutHandlers>(NO_HANDLERS);
  const search = useRef<((initialQuery: string) => void) | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const registerPageShortcuts = useCallback((handlers: PageShortcutHandlers) => {
    page.current = handlers;
    return () => {
      if (page.current === handlers) page.current = NO_HANDLERS;
    };
  }, []);
  const registerSearch = useCallback((open: (initialQuery: string) => void) => {
    search.current = open;
    return () => {
      if (search.current === open) search.current = null;
    };
  }, []);
  const pageHandlers = useCallback(() => page.current, []);
  const openSearch = useCallback((initialQuery: string) => search.current?.(initialQuery), []);
  const value = useMemo(
    () => ({ registerPageShortcuts, registerSearch, pageHandlers, openSearch, helpOpen, setHelpOpen }),
    [registerPageShortcuts, registerSearch, pageHandlers, openSearch, helpOpen],
  );
  return <ShortcutContext.Provider value={value}>{children}</ShortcutContext.Provider>;
}

/** Null outside the app shell (isolated component tests), so registering is optional. */
export function useShortcuts(): ShortcutContextValue | null {
  return useContext(ShortcutContext);
}

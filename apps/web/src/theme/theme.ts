export type Theme = "light" | "dark";

/** Also read by the inline script in index.html. */
export const THEME_STORAGE_KEY = "gemtrade:theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

function isTheme(value: string | null): value is Theme {
  return value === "light" || value === "dark";
}

function readStoredTheme(storage: Pick<Storage, "getItem">): Theme | null {
  const stored = storage.getItem(THEME_STORAGE_KEY);
  return isTheme(stored) ? stored : null;
}

export function resolveTheme(storage: Pick<Storage, "getItem">, prefersDark: boolean): Theme {
  return readStoredTheme(storage) ?? (prefersDark ? "dark" : "light");
}

export function oppositeTheme(theme: Theme): Theme {
  return theme === "dark" ? "light" : "dark";
}

export function systemPrefersDark(): boolean {
  return globalThis.matchMedia?.(DARK_QUERY).matches ?? false;
}

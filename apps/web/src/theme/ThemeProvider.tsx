import { useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { oppositeTheme, resolveTheme, systemPrefersDark, THEME_STORAGE_KEY, type Theme } from "./theme";
import { ThemeContext, type WipeOrigin } from "./theme-context";

const NO_STORED_VALUE = { getItem: () => null };

// Storage access throws when cookies are blocked; the theme then lasts for this visit only.
function initialTheme(): Theme {
  try {
    return resolveTheme(localStorage, systemPrefersDark());
  } catch (error) {
    console.warn("theme preference is unreadable, using the system theme", error);
    return resolveTheme(NO_STORED_VALUE, systemPrefersDark());
  }
}

function persistTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch (error) {
    console.warn("theme preference was not saved", error);
  }
}

function runWithWipe(origin: WipeOrigin, update: () => void): void {
  if (typeof document.startViewTransition !== "function") {
    update();
    return;
  }
  const { style } = document.documentElement;
  style.setProperty("--wipe-x", `${origin.x}px`);
  style.setProperty("--wipe-y", `${origin.y}px`);
  // The transition snapshots the DOM when the callback returns, so React must commit inside it.
  document.startViewTransition(() => flushSync(update));
}

export function ThemeProvider({ children }: { readonly children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(initialTheme);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const toggleTheme = useCallback(
    (origin: WipeOrigin) => {
      const next = oppositeTheme(theme);
      persistTheme(next);
      runWithWipe(origin, () => setTheme(next));
    },
    [theme],
  );

  const value = useMemo(() => ({ theme, toggleTheme }), [theme, toggleTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

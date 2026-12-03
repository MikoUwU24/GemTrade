import { createContext, useContext } from "react";
import type { Theme } from "./theme";

export interface WipeOrigin {
  readonly x: number;
  readonly y: number;
}

export interface ThemeContextValue {
  readonly theme: Theme;
  readonly toggleTheme: (origin: WipeOrigin) => void;
}

export const ThemeContext = createContext<ThemeContextValue>({ theme: "light", toggleTheme: () => undefined });

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}

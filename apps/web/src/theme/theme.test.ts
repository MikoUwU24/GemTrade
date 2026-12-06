import { expect, it } from "vitest";
import { oppositeTheme, resolveTheme, THEME_STORAGE_KEY } from "./theme";

const storageWith = (value: string | null) => ({ getItem: (key: string) => (key === THEME_STORAGE_KEY ? value : null) });

it("prefers the stored theme over the system preference", () => {
  expect(resolveTheme(storageWith("light"), true)).toBe("light");
});

it("falls back to the system preference when nothing valid is stored", () => {
  expect(resolveTheme(storageWith(null), true)).toBe("dark");
  expect(resolveTheme(storageWith("sepia"), false)).toBe("light");
});

it("toggles between the two themes", () => {
  expect(oppositeTheme("light")).toBe("dark");
  expect(oppositeTheme("dark")).toBe("light");
});

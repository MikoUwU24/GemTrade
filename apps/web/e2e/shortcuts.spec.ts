// F-28 / spec §6.1: single-key shortcuts open search, switch the chart timeframe and show the help.
import { expect, test } from "@playwright/test";
import { specClientHeaders } from "./support/client-ip";

const SPEC_CLIENT_ID = 15;

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

test("a letter on the board opens search with that letter", async ({ page }) => {
  await page.goto("/board");
  await expect(page.getByRole("heading", { name: "Bảng giá" })).toBeAttached();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("f");
  await expect(page.getByRole("combobox", { name: "Tìm mã" })).toHaveValue("F");
  await expect(page.getByRole("combobox", { name: "Tìm mã" })).toBeFocused();
});

test("2 switches the symbol chart to 5m and ? opens the help", async ({ page }) => {
  await page.goto("/symbol/FPT");
  const timeframes = page.getByRole("radiogroup", { name: "Khung thời gian" });
  await expect(timeframes).toBeVisible();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("2");
  await expect(timeframes.getByRole("radio", { name: "5m", exact: true })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Phím tắt" })).toBeVisible();
});

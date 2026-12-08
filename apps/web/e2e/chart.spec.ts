import { expect, test } from "@playwright/test";
import pg from "pg";
import { specClientHeaders } from "./support/client-ip";

const SPEC_CLIENT_ID = 4;
const DEFAULT_DATABASE_URL = "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const SYMBOL = "FPT";
const RELATIVE_TOLERANCE = 1e-6;

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

async function latestRsi14(symbol: string): Promise<number> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ rsi14: number | null }>(
      "SELECT rsi14 FROM indicators_daily WHERE symbol = $1 ORDER BY date DESC LIMIT 1",
      [symbol],
    );
    const value = rows[0]?.rsi14;
    if (value === null || value === undefined) {
      throw new Error(`No indicators_daily.rsi14 for ${symbol}; run compute-indicators against the dev DB first.`);
    }
    return value;
  } finally {
    await client.end();
  }
}

test("legend RSI 14 at the last bar equals indicators_daily.rsi14", async ({ page }) => {
  const expected = await latestRsi14(SYMBOL);

  await page.goto("/");
  const search = page.getByRole("combobox", { name: "Tìm mã" });
  await search.fill(SYMBOL);
  await expect(page.getByRole("option").first()).toContainText(SYMBOL);
  await search.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/symbol/${SYMBOL}`));

  for (const label of ["Bollinger Bands", "RSI"]) {
    await page.getByRole("button", { name: `Thêm ${label}` }).click();
    await page.getByRole("button", { name: "Thêm vào biểu đồ" }).click();
  }
  await expect(page.getByRole("button", { name: "Bỏ Bollinger Bands 20,2" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Bỏ RSI 14" })).toBeVisible();

  const rsiValue = page.getByLabel("Chú giải").locator("p", { hasText: "RSI 14" }).locator("[data-value]");
  await expect(rsiValue).toHaveCount(1);
  const actual = Number(await rsiValue.getAttribute("data-value"));

  expect(Number.isFinite(actual)).toBe(true);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(RELATIVE_TOLERANCE * Math.max(1, Math.abs(expected)));
  console.log(`RSI14 legend=${actual} db=${expected}`);
});

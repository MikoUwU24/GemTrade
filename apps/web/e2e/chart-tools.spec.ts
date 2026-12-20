// Users `e2e-draw+*@example.test` and their chart_layouts rows stay in the dev DB (same pattern as account.spec.ts).
import { expect, test, type Page } from "@playwright/test";

import { specClientHeaders, specClientIp } from "./support/client-ip";
import { createVerifiedUser, signInPage } from "./support/users";

const SPEC_CLIENT_ID = 8;
const SYNC_BUDGET_MS = 2_000;
const LAYOUT_SAVE_TIMEOUT_MS = 10_000;
const CHART_POINT = { xRatio: 0.4, yRatio: 0.35 } as const;
const COUNT_ATTRIBUTE = "data-count";
const SECOND_POINT = { xRatio: 0.55, yRatio: 0.6 } as const;

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

function drawingCount(page: Page) {
  return page.getByTestId("drawing-count");
}

async function openChart(page: Page, timeframe: string): Promise<void> {
  await page.goto(`/symbol/FPT?tf=${timeframe}`);
  await expect(page.getByRole("group", { name: "Công cụ vẽ" })).toBeVisible();
}

/** Arms the horizontal-line tool, clicks once on the price pane and waits for the debounced save. */
async function drawHorizontalLine(page: Page, point: { readonly xRatio: number; readonly yRatio: number }): Promise<void> {
  const chart = page.getByRole("group", { name: "Công cụ vẽ" }).locator("xpath=following-sibling::div[1]");
  const box = await chart.boundingBox();
  if (box === null) throw new Error("The price chart has no bounding box; is it rendered?");
  const saved = page.waitForResponse(
    (response) => response.request().method() === "PUT" && response.url().includes("/chart-layouts/FPT") && response.ok(),
    { timeout: LAYOUT_SAVE_TIMEOUT_MS },
  );
  await page.getByRole("button", { name: "Đường ngang" }).click();
  // A locator click scrolls the chart into view first; raw page coordinates can fall below the fold.
  await chart.click({ position: { x: box.width * point.xRatio, y: box.height * point.yRatio } });
  await saved;
}

test("a drawing survives a timeframe change and reaches a second session within 2 s (F-20, BR-113, RF13)", async ({ page, browser }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-draw", clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);
  await openChart(page, "1D");
  await expect(drawingCount(page)).toHaveAttribute(COUNT_ATTRIBUTE, "0");

  await drawHorizontalLine(page, CHART_POINT);
  await expect(drawingCount(page)).toHaveAttribute(COUNT_ATTRIBUTE, "1");

  await page.goto("/symbol/FPT?tf=1h");
  await expect(drawingCount(page)).toHaveAttribute(COUNT_ATTRIBUTE, "1");

  const otherContext = await browser.newContext({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });
  try {
    const other = await otherContext.newPage();
    await signInPage(other, email);
    await openChart(other, "1D");
    await expect(drawingCount(other)).toHaveAttribute(COUNT_ATTRIBUTE, "1");

    await openChart(page, "1D");
    await drawHorizontalLine(page, SECOND_POINT);
    await expect.poll(() => drawingCount(other).getAttribute(COUNT_ATTRIBUTE), { timeout: SYNC_BUDGET_MS }).toBe("2");
  } finally {
    await otherContext.close();
  }
});

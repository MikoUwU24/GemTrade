// F-28 / spec §6.2: a signed-in user's board column choice is saved to the account and survives a reload.
import { expect, test } from "@playwright/test";
import { specClientHeaders, specClientIp } from "./support/client-ip";
import { createVerifiedUser, signInPage } from "./support/users";

const SPEC_CLIENT_ID = 16;

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

test("hiding Tổng KL is kept after a reload", async ({ page }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-cols", clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);
  await page.goto("/board");
  const volumeHeader = page.getByRole("columnheader", { name: /Tổng KL/ });
  await expect(volumeHeader).toBeVisible();

  await page.getByRole("button", { name: "Cột" }).click();
  const saved = page.waitForResponse((response) => response.url().endsWith("/me/settings") && response.request().method() === "PUT");
  await page.getByRole("checkbox", { name: "Tổng KL" }).uncheck();
  expect((await saved).ok()).toBe(true);
  await expect(volumeHeader).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole("columnheader", { name: "Trần" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /Tổng KL/ })).toHaveCount(0);
});

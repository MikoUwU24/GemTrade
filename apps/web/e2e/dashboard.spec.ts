import { expect, test } from "@playwright/test";
import { skipOnboardingTour } from "./support/users";
import { waitForVerificationLink } from "./mailpit";
import { specClientHeaders } from "./support/client-ip";

const SPEC_CLIENT_ID = 5;
const PASSWORD = "E2e-Passw0rd!-long-enough";

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

test("login, run Value preset on /screener, and view account_overview on /dashboard", async ({ page }) => {
  const email = `e2e+dashboard+${Date.now()}@example.test`;

  await page.goto("/register");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Biệt danh").fill("e2e-dashboard");
  await page.getByLabel("Mật khẩu").fill(PASSWORD);
  await page.getByLabel("Tôi đồng ý với điều khoản sử dụng").check();
  await page.getByRole("button", { name: "Đăng ký" }).click();
  await expect(page.getByText("Kiểm tra email của bạn")).toBeVisible();

  await page.goto(await waitForVerificationLink(email));
  await expect(page.getByText("Email đã được xác thực")).toBeVisible();

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Mật khẩu").fill(PASSWORD);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await expect(page.getByRole("button", { name: "Đăng xuất" })).toBeVisible();
  await skipOnboardingTour(page);

  await page.goto("/screener");
  await page.getByRole("button", { name: "Giá trị" }).click();
  await expect(page.getByRole("table")).toBeVisible();

  await page.goto("/dashboard");
  const accountWidget = page.locator('[data-widget-id="account_overview"]');
  await expect(accountWidget).toBeVisible();
  await expect(accountWidget.getByRole("heading", { name: "Tổng quan tài khoản" })).toBeVisible();
});

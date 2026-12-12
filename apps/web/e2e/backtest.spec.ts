import { BACKTEST_DISCLAIMER } from "@gemtrade/contracts";
import { expect, test } from "@playwright/test";
import { skipOnboardingTour } from "./support/users";
import { waitForVerificationLink } from "./mailpit";
import { specClientHeaders } from "./support/client-ip";

const SPEC_CLIENT_ID = 3;
const PASSWORD = "E2e-Passw0rd!-long-enough";

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

test("register, verify, submit FPT backtest on /backtest, and view queued result on /backtest/$id", async ({
  page,
}) => {
  const email = `e2e+backtest+${Date.now()}@example.test`;

  await page.goto("/register");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Biệt danh").fill("e2e-backtest");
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

  await page.goto("/backtest");
  await page.getByLabel("Mã chứng khoán").fill("FPT");
  await page.getByLabel("Từ ngày").fill("2024-01-01");
  await page.getByLabel("Đến ngày").fill("2025-01-01");
  await page.getByLabel("Giá trị vế phải mua 1").fill("44.500");
  await page.getByRole("button", { name: "Chạy backtest" }).click();

  await expect(page).toHaveURL(/\/backtest\/[0-9a-f-]+$/i);
  await expect(page.getByText("Đang chờ chạy")).toBeVisible();
  await expect(page.getByText(BACKTEST_DISCLAIMER)).toBeVisible();
});

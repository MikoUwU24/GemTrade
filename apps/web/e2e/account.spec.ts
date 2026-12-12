import { expect, test } from "@playwright/test";
import { skipOnboardingTour } from "./support/users";
import { waitForVerificationLink } from "./mailpit";
import { specClientHeaders } from "./support/client-ip";

const SPEC_CLIENT_ID = 1;
const SYMBOL = "FPT";
const PASSWORD = "E2e-Passw0rd!-long-enough";

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

test("sign up, verify by email, sign in, keep a watchlist, sign out", async ({ page }) => {
  const email = `e2e+${Date.now()}@example.test`;

  await page.goto("/register");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Biệt danh").fill("e2e");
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

  await page.goto(`/symbol/${SYMBOL}`);
  const panel = page.getByRole("region", { name: "Danh sách theo dõi" });
  await page.getByRole("button", { name: "+ Watchlist" }).click();
  await expect(panel.getByRole("link", { name: SYMBOL })).toBeVisible();

  await page.reload();
  await expect(panel.getByRole("link", { name: SYMBOL })).toBeVisible();

  await page.getByRole("button", { name: "Đăng xuất" }).click();
  await expect(page.getByRole("link", { name: "Đăng nhập" })).toBeVisible();
  await page.goto(`/symbol/${SYMBOL}`);
  await expect(page.getByRole("link", { name: "Đăng nhập" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Danh sách theo dõi" })).toHaveCount(0);
});

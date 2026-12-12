import { expect, test } from "@playwright/test";
import { skipOnboardingTour } from "./support/users";
import { waitForVerificationLink } from "./mailpit";
import { specClientHeaders } from "./support/client-ip";
import { E2E_UPCOMING_SEASON_ID, E2E_UPCOMING_SEASON_NAME } from "./support/seed";

const SPEC_CLIENT_ID = 7;
const PASSWORD = "E2e-Passw0rd!-long-enough";

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

test("register, verify via Mailpit, open /seasons/$id and join upcoming season", async ({ page }) => {
  const email = `e2e-seasons+${Date.now()}@example.test`;

  await page.goto("/register");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Biệt danh").fill("e2e_season");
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

  await page.goto(`/seasons/${E2E_UPCOMING_SEASON_ID}`);
  await expect(page.getByRole("heading", { name: E2E_UPCOMING_SEASON_NAME })).toBeVisible();

  const joinButton = page.getByRole("button", { name: "Đăng ký" });
  await expect(joinButton).toBeVisible();
  await joinButton.click();

  await expect(page.getByText("Đã tham gia")).toBeVisible();
  await expect(page.getByRole("button", { name: "Đăng ký" })).toHaveCount(0);

  await page.reload();
  await expect(page.getByText("Đã tham gia")).toBeVisible();
});

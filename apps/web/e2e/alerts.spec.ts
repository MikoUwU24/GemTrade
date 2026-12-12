import { expect, test } from "@playwright/test";
import { skipOnboardingTour } from "./support/users";
import { waitForVerificationLink } from "./mailpit";
import { specClientHeaders } from "./support/client-ip";

const SPEC_CLIENT_ID = 2;
const SYMBOL = "FPT";
const PASSWORD = "E2e-Passw0rd!-long-enough";

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

test("create an alert on FPT, see it in the list, and pause it", async ({ page }) => {
  const email = `e2e+alerts+${Date.now()}@example.test`;

  await page.goto("/register");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Biệt danh").fill("e2e-alerts");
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

  await page.goto(`/alerts?symbol=${SYMBOL}`);
  await expect(page.getByLabel("Mã chứng khoán")).toHaveValue(SYMBOL);
  await page.getByLabel("Giá trị vế phải 1").fill("44.500");
  await page.getByRole("button", { name: "Tạo cảnh báo" }).click();

  await expect(page.getByText("Giá >= 44.500")).toBeVisible();
  await expect(page.getByText("Đang hoạt động")).toBeVisible();

  await page.getByRole("button", { name: "Tạm dừng" }).click();
  await expect(page.getByRole("button", { name: "Tiếp tục" })).toBeVisible();
});

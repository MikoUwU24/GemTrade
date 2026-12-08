import { expect, type Page } from "@playwright/test";
import { waitForVerificationLink } from "../mailpit";

export const E2E_PASSWORD = "E2e-Realtime-Passw0rd!-long";
const DEFAULT_API_PORT = 3005;
const DEFAULT_WEB_PORT = 5175;
const EMAIL_SUFFIX_MOD = 1000;

export async function createVerifiedUser(options?: {
  readonly prefix?: string;
  readonly apiOrigin?: string;
  readonly webOrigin?: string;
  readonly clientIp?: string;
}): Promise<{ readonly email: string }> {
  const prefix = options?.prefix ?? "e2e-rt";
  const apiOrigin = options?.apiOrigin ?? `http://localhost:${process.env.PLAYWRIGHT_API_PORT ?? DEFAULT_API_PORT}`;
  const webOrigin = options?.webOrigin ?? `http://localhost:${process.env.PLAYWRIGHT_WEB_PORT ?? DEFAULT_WEB_PORT}`;
  const ipHeaders: Record<string, string> =
    options?.clientIp === undefined ? {} : { "cf-connecting-ip": options.clientIp };
  const email = `${prefix}+${Date.now()}-${Math.floor(Math.random() * EMAIL_SUFFIX_MOD)}@example.test`;
  const registerResponse = await fetch(`${apiOrigin}/api/v1/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: webOrigin, ...ipHeaders },
    body: JSON.stringify({ email, nickname: prefix, password: E2E_PASSWORD, acceptTerms: true }),
  });
  expect(registerResponse.ok).toBe(true);
  const link = await waitForVerificationLink(email);
  const token = new URL(link).searchParams.get("token");
  expect(token).toBeTruthy();
  const verifyResponse = await fetch(`${apiOrigin}/api/v1/auth/verify-email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: webOrigin, ...ipHeaders },
    body: JSON.stringify({ token }),
  });
  expect(verifyResponse.ok).toBe(true);
  return { email };
}

export async function signInPage(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Mật khẩu").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await expect(page.getByRole("button", { name: "Đăng xuất" })).toBeVisible();
}

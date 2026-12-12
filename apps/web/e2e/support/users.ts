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
  await markOnboardingDone({ email, apiOrigin, webOrigin, ipHeaders });
  return { email };
}

/**
 * F-28: a new verified user gets the onboarding tour overlay on first sign-in, which would cover
 * whatever the spec clicks. Specs that test the tour itself use their own user setup.
 */
async function markOnboardingDone(input: {
  readonly email: string;
  readonly apiOrigin: string;
  readonly webOrigin: string;
  readonly ipHeaders: Record<string, string>;
}): Promise<void> {
  const headers = { "content-type": "application/json", origin: input.webOrigin, ...input.ipHeaders };
  const login = await fetch(`${input.apiOrigin}/api/v1/auth/login`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email: input.email, password: E2E_PASSWORD }),
  });
  expect(login.ok).toBe(true);
  const cookie = login.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  const settings = await fetch(`${input.apiOrigin}/api/v1/me/settings`, {
    method: "PUT",
    headers: { ...headers, cookie },
    body: JSON.stringify({ onboardingDone: true }),
  });
  expect(settings.ok).toBe(true);
  const logout = await fetch(`${input.apiOrigin}/api/v1/auth/logout`, { method: "POST", headers: { origin: input.webOrigin, ...input.ipHeaders, cookie } });
  expect(logout.ok).toBe(true);
}

export async function signInPage(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Mật khẩu").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await expect(page.getByRole("button", { name: "Đăng xuất" })).toBeVisible();
}

/** A user registered through the UI sees the onboarding tour on first sign-in (F-28); skip it and confirm it stays closed. */
export async function skipOnboardingTour(page: Page): Promise<void> {
  const tour = page.getByRole("dialog", { name: "Tìm mã" });
  await expect(tour).toBeVisible();
  await page.getByRole("button", { name: "Bỏ qua" }).click();
  await expect(tour).toHaveCount(0);
}

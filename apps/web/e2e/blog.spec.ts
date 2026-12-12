// F-30: an admin schedules a market_view post a few seconds ahead; a guest sees it once publish_at
// passes, with the disclaimer (BR-158); a cover over 2 MB is refused (BR-157).
import { expect, test, type Browser } from "@playwright/test";
import pg from "pg";
import { specClientHeaders, specClientIp } from "./support/client-ip";
import { createVerifiedUser, signInPage } from "./support/users";

const SPEC_CLIENT_ID = 14;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const SCHEDULE_AHEAD_MS = 3000;
const VN_OFFSET_MS = 25_200_000;
const LOCAL_SECONDS_LENGTH = 19;
const APPEAR_TIMEOUT_MS = 10_000;
const OVERSIZED_BYTES = 3_145_728; // 3 MiB, over the 2 MiB cap
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const DISCLAIMER = "Nội dung mang tính học tập, không phải khuyến nghị đầu tư.";

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

const runTag = String(Date.now());
const title = `E2E nhận định thị trường ${runTag}`;
const slug = `e2e-nhan-dinh-thi-truong-${runTag}`;

async function withDatabase<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

function vnLocalSecondsFromNow(aheadMs: number): string {
  return new Date(Date.now() + aheadMs + VN_OFFSET_MS).toISOString().slice(0, LOCAL_SECONDS_LENGTH);
}

// Each look uses a fresh context: the public list is served with max-age=60, so a reused browser
// cache would hide the server's publish_at boundary behind its own staleness.
async function guestSeesTitle(browser: Browser): Promise<boolean> {
  const context = await browser.newContext({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });
  try {
    const page = await context.newPage();
    await page.goto("/blog");
    await page.getByRole("heading", { name: "Blog", level: 1 }).waitFor();
    await page.getByRole("list", { name: "Danh sách bài viết" }).or(page.getByText("Chưa có bài viết")).first().waitFor();
    return (await page.getByRole("link", { name: title }).count()) > 0;
  } finally {
    await context.close();
  }
}

test.afterAll(async () => {
  await withDatabase((client) => client.query("DELETE FROM blog_posts WHERE slug = $1", [slug]));
});

test("an admin schedules a market_view post that a guest sees once it is due", async ({ page, browser }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-blog", clientIp: specClientIp(SPEC_CLIENT_ID) });
  await withDatabase((client) => client.query("UPDATE users SET role = 'admin' WHERE email = $1", [email]));
  await signInPage(page, email);

  await page.goto("/admin/blog");
  await page.getByRole("button", { name: "Bài mới" }).click();
  await page.getByLabel("Tiêu đề").fill(title);
  await expect(page.getByLabel("Đường dẫn")).toHaveValue(slug);
  await page.getByLabel("Chuyên mục").selectOption("market_view");
  await page.getByLabel("Nội dung Markdown").fill("VN-Index **tích lũy** quanh vùng hỗ trợ (bài kiểm thử).");
  await page.getByLabel("Lịch đăng (giờ Việt Nam)").fill(vnLocalSecondsFromNow(SCHEDULE_AHEAD_MS));
  await page.getByRole("button", { name: "Lên lịch" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ẩn" })).toBeVisible();

  await expect.poll(() => guestSeesTitle(browser), { timeout: APPEAR_TIMEOUT_MS }).toBe(true);

  const guest = await browser.newContext({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });
  const guestPage = await guest.newPage();
  await guestPage.goto(`/blog/${slug}`);
  await expect(guestPage.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(guestPage.getByText(DISCLAIMER)).toBeVisible();
  await guest.close();

  const oversized = Buffer.alloc(OVERSIZED_BYTES);
  PNG_SIGNATURE.copy(oversized);
  await page.getByLabel("Ảnh bìa").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: oversized });
  await expect(page.getByRole("alert")).toContainText("2 MB");
});

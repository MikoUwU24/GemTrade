// F-30 community blog: a user publishes at once (BR-207), a guest reads with the warning (BR-208), a
// second user likes and comments (BR-209, BR-210), an admin removes the post (BR-212) and guests get 404.
import { expect, test, type Browser, type Page } from "@playwright/test";
import pg from "pg";
import { specClientHeaders, specClientIp } from "./support/client-ip";
import { createVerifiedUser, signInPage } from "./support/users";

const SPEC_CLIENT_ID = 27;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const DISCLAIMER = "Nội dung mang tính học tập, không phải khuyến nghị đầu tư.";
const EXIF_SECRET = "GPS-10.7769-106.7009";
const JPEG_START_BYTES = 2;
const APP1_MARKER = Buffer.from("ffe1", "hex");
const APP1_LENGTH_BYTES = 2;
const NOT_FOUND = 404;

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

const title = `E2E bài cộng đồng ${String(Date.now())}`;

async function withDatabase<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function openSignedIn(browser: Browser, prefix: string, role = "user"): Promise<Page> {
  const { email } = await createVerifiedUser({ prefix, clientIp: specClientIp(SPEC_CLIENT_ID) });
  await withDatabase((client) => client.query("UPDATE users SET role = $2 WHERE email = $1", [email, role]));
  const context = await browser.newContext({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });
  const page = await context.newPage();
  await signInPage(page, email);
  return page;
}

/** A real JPEG carrying an EXIF segment, the way a phone photo carries its position. */
async function jpegWithExif(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 40;
    canvas.height = 30;
    return canvas.toDataURL("image/jpeg").split(",")[1] ?? "";
  });
  const jpeg = Buffer.from(base64, "base64");
  const payload = Buffer.from(`Exif\0\0${EXIF_SECRET}`);
  const length = Buffer.alloc(APP1_LENGTH_BYTES);
  length.writeUInt16BE(payload.length + APP1_LENGTH_BYTES);
  return Buffer.concat([jpeg.subarray(0, JPEG_START_BYTES), APP1_MARKER, length, payload, jpeg.subarray(JPEG_START_BYTES)]);
}

test.afterAll(async () => {
  await withDatabase(async (client) => {
    const { rows } = await client.query<{ cover_image_id: string | null }>("DELETE FROM blog_posts WHERE title = $1 RETURNING cover_image_id", [title]);
    await client.query("DELETE FROM blog_images WHERE id = ANY($1::uuid[])", [rows.map((row) => row.cover_image_id)]);
  });
});

test("a community post is published, read, liked, discussed and removed", async ({ page: guest, browser }) => {
  const author = await openSignedIn(browser, "e2e-cb-author");
  await author.goto("/my-posts");
  await author.getByRole("button", { name: "Bài mới" }).click();
  await author.getByLabel("Tiêu đề").fill(title);
  await author.getByLabel("Nội dung Markdown").fill("Ghi chép **học tập** về định giá.");
  await author.getByLabel("Ảnh bìa").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: await jpegWithExif(author) });
  await expect(author.getByAltText("Ảnh bìa hiện tại")).toBeVisible();
  await author.getByRole("button", { name: "Đăng bài" }).click();
  const ownLink = author.getByRole("link", { name: title });
  await expect(ownLink).toBeVisible();
  const path = (await ownLink.getAttribute("href")) ?? "";

  const stored = await withDatabase((client) =>
    client.query<{ bytes: Buffer }>("SELECT i.bytes FROM blog_images i JOIN blog_posts p ON p.cover_image_id = i.id WHERE p.title = $1", [title]),
  );
  expect(stored.rows).toHaveLength(1);
  expect(stored.rows[0]?.bytes.includes(EXIF_SECRET)).toBe(false);

  await guest.goto("/blog");
  await guest.getByRole("tab", { name: "Cộng đồng" }).click();
  await guest.getByRole("link", { name: title }).click();
  await expect(guest.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(guest.getByText(DISCLAIMER)).toBeVisible();
  await expect(guest.getByRole("link", { name: /^Thích/ })).toBeVisible();

  const reader = await openSignedIn(browser, "e2e-cb-reader");
  await reader.goto(path);
  await reader.getByRole("button", { name: "Thích (0)" }).click();
  await expect(reader.getByRole("button", { name: "Đã thích (1)" })).toBeVisible();
  await reader.getByLabel("Viết bình luận").fill("Bài hay, cảm ơn bạn.");
  await reader.getByRole("button", { name: "Gửi", exact: true }).click();
  await expect(reader.getByRole("list", { name: "Danh sách bình luận" })).toContainText("Bài hay, cảm ơn bạn.");
  await reader.getByRole("button", { name: "Báo cáo bài viết" }).click();
  await reader.getByRole("button", { name: "Gửi báo cáo" }).click();
  await expect(reader.getByText("Đã gửi báo cáo. Cảm ơn bạn.")).toBeVisible();

  await author.goto("/notifications");
  await expect(author.getByText("Bài viết có bình luận mới").first()).toBeVisible();

  const admin = await openSignedIn(browser, "e2e-cb-admin", "admin");
  await admin.goto("/admin/blog");
  await admin.getByRole("tab", { name: "Báo cáo" }).click();
  const reported = admin.getByRole("listitem").filter({ hasText: title });
  await reported.getByLabel(`Lý do xử lý ${title}`).fill("Bài kiểm thử");
  await reported.getByRole("button", { name: "Gỡ" }).click();
  await expect(reported).toContainText("Đã gỡ");

  // Asked through the API with a fresh request context: the browser may keep its 60 s copy.
  const gone = await guest.request.get(`/api/v1/blog/posts/${path.replace("/blog/", "")}`);
  expect(gone.status()).toBe(NOT_FOUND);
  await author.goto("/my-posts");
  await expect(author.getByText("Lý do: Bài kiểm thử")).toBeVisible();
});

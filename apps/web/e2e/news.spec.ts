// F-29 / F-22: news reach the home page, /news and the symbol page. Rows are seeded with SQL into
// the dev DB (no RSS fetch in E2E) and removed afterwards with their source (ON DELETE CASCADE).
import { expect, test } from "@playwright/test";
import pg from "pg";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const SOURCE = "e2e-news-vn";
const FPT_TITLE = "E2E: FPT công bố kế hoạch mẫu (tin kiểm thử)";
const OTHER_TITLE = "E2E: Tin thị trường chung (tin kiểm thử)";

async function withDatabase<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

test.beforeAll(async () => {
  await withDatabase(async (client) => {
    await client.query("DELETE FROM news_sources WHERE id = $1", [SOURCE]);
    await client.query(
      "INSERT INTO news_sources (id, name, region, feed_url, language) VALUES ($1, 'Nguồn E2E', 'vn', 'https://feed.test/e2e-news.rss', 'vi')",
      [SOURCE],
    );
    const tagged = await client.query<{ id: string }>(
      "INSERT INTO news_items (source_id, region, url, title, title_key, language, published_at, fetched_at)" +
        " VALUES ($1, 'vn', 'https://news.test/e2e-fpt', $2, 'e2e fpt', 'vi', now(), now()) RETURNING id",
      [SOURCE, FPT_TITLE],
    );
    await client.query("INSERT INTO news_item_symbols (news_id, symbol) VALUES ($1, 'FPT')", [tagged.rows[0]?.id]);
    await client.query(
      "INSERT INTO news_items (source_id, region, url, title, title_key, language, published_at, fetched_at)" +
        " VALUES ($1, 'vn', 'https://news.test/e2e-other', $2, 'e2e other', 'vi', now() - interval '1 minute', now())",
      [SOURCE, OTHER_TITLE],
    );
  });
});

test.afterAll(async () => {
  await withDatabase((client) => client.query("DELETE FROM news_sources WHERE id = $1", [SOURCE]));
});

test("a guest sees the latest news on the home page", async ({ page }) => {
  await page.goto("/");
  const block = page.getByRole("region", { name: "Tin mới" });
  await expect(block.getByRole("link", { name: FPT_TITLE })).toBeVisible();
  await expect(block.getByRole("link", { name: FPT_TITLE })).toHaveAttribute("target", "_blank");
  await expect(page.getByRole("link", { name: "Tạo tài khoản" })).toBeVisible();
});

test("/news filters by symbol", async ({ page }) => {
  await page.goto("/news?symbol=FPT");
  const list = page.getByRole("list", { name: "Danh sách tin" });
  await expect(list.getByRole("link", { name: FPT_TITLE })).toBeVisible();
  await expect(list.getByRole("link", { name: OTHER_TITLE })).toHaveCount(0);
});

test("the symbol page lists related news", async ({ page }) => {
  await page.goto("/symbol/FPT");
  const block = page.getByRole("region", { name: "Tin liên quan FPT" });
  await expect(block.getByRole("link", { name: FPT_TITLE })).toBeVisible();
});

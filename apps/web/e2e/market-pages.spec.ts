// Reads the dev DB: rows it lacks are seeded and removed again, existing prices are left alone.
import { expect, test } from "@playwright/test";
import pg from "pg";
import { specClientHeaders } from "./support/client-ip";
import { valkeyCommands } from "./support/valkey";

const SPEC_CLIENT_ID = 19;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const VALKEY_DB = 13;
const E2E_SOURCE = "e2e";
const SYMBOL = "VOD.L";
const INSTRUMENTS = [
  { symbol: SYMBOL, name: "Vodafone Group", exchange: "LSE", kind: "stock", sector: "Telecommunications Service Providers" },
  { symbol: "BT-A.L", name: "BT Group", exchange: "LSE", kind: "stock", sector: "Telecommunications Service Providers" },
  { symbol: "FTSE.L", name: "FTSE 100", exchange: "INDEX", kind: "index", sector: null },
] as const;
const BAR_DAYS = 30;
const CLOSE = 12_345; // 123,45 GBX
const VOLUME = 5_000_000;
const NEWS_SOURCE = "e2e-market-pages";
const NEWS_TITLE = "Vodafone E2E headline";
const DIGEST = "Điểm tin";

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

const inserted = { instruments: [] as string[], groups: [] as string[], bars: [] as string[] };

async function withDatabase(work: (client: pg.Client) => Promise<void>): Promise<void> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await work(client);
  } finally {
    await client.end();
  }
}

async function seedInstrument(client: pg.Client, instrument: (typeof INSTRUMENTS)[number]): Promise<void> {
  const { symbol, name, exchange, kind, sector } = instrument;
  const created = await client.query(
    `INSERT INTO instruments (symbol, exchange, name, kind, price_scale, status, market, currency, sector)
     VALUES ($1, $2, $3, $4, 2, 'listed', 'lse', 'GBP', $5) ON CONFLICT (symbol) DO NOTHING`,
    [symbol, exchange, name, kind, sector],
  );
  if ((created.rowCount ?? 0) > 0) inserted.instruments.push(symbol);
  if (kind === "stock") {
    const grouped = await client.query(
      `INSERT INTO instrument_groups (code, symbol) VALUES ('LSE_UNIVERSE', $1) ON CONFLICT DO NOTHING`,
      [symbol],
    );
    if ((grouped.rowCount ?? 0) > 0) inserted.groups.push(symbol);
  }
  // Only a symbol without any bar gets test bars, so real history is never mixed with them.
  const bars = await client.query(
    `INSERT INTO ohlcv_1d (symbol, date, open, high, low, close, volume, source)
     SELECT $1, current_date - day, $2, $2, $2, $2, $3, $4 FROM generate_series(1, $5::int) AS day
     WHERE NOT EXISTS (SELECT 1 FROM ohlcv_1d WHERE symbol = $1)`,
    [symbol, CLOSE, VOLUME, E2E_SOURCE, BAR_DAYS],
  );
  if ((bars.rowCount ?? 0) > 0) inserted.bars.push(symbol);
}

async function seedNews(client: pg.Client): Promise<void> {
  await client.query(`DELETE FROM news_sources WHERE id = $1`, [NEWS_SOURCE]);
  await client.query(
    `INSERT INTO news_sources (id, name, region, feed_url, language) VALUES ($1, 'E2E News', 'eu', 'https://feed.test/e2e-market-pages.rss', 'en')`,
    [NEWS_SOURCE],
  );
  const item = await client.query<{ id: string }>(
    `INSERT INTO news_items (source_id, region, url, title, title_key, language, published_at, fetched_at)
     VALUES ($1, 'eu', 'https://news.test/e2e-market-pages', $2, 'vodafone e2e headline', 'en', now(), now()) RETURNING id`,
    [NEWS_SOURCE, NEWS_TITLE],
  );
  await client.query(`INSERT INTO news_item_symbols (news_id, symbol) VALUES ($1, $2)`, [item.rows[0]?.id, SYMBOL]);
}

/** Cached pages outlive a run by 15 minutes and would hide rows seeded since. */
async function clearPageCache(): Promise<void> {
  const deleteMatching = "for _, key in ipairs(redis.call('KEYS', ARGV[1])) do redis.call('DEL', key) end";
  await valkeyCommands(
    [["EVAL", deleteMatching, "0", "mkt:ov:lse:*"], ["EVAL", deleteMatching, "0", `sym:ov:${SYMBOL}:*`]],
    { db: VALKEY_DB },
  );
}

test.beforeAll(async () => {
  await withDatabase(async (client) => {
    for (const instrument of INSTRUMENTS) await seedInstrument(client, instrument);
    await seedNews(client);
  });
  await clearPageCache();
});

test.afterAll(async () => {
  await withDatabase(async (client) => {
    await client.query(`DELETE FROM news_sources WHERE id = $1`, [NEWS_SOURCE]);
    await client.query(`DELETE FROM ohlcv_1d WHERE symbol = ANY($1) AND source = $2`, [inserted.bars, E2E_SOURCE]);
    await client.query(`DELETE FROM instrument_groups WHERE code = 'LSE_UNIVERSE' AND symbol = ANY($1)`, [inserted.groups]);
    await client.query(`DELETE FROM instruments WHERE symbol = ANY($1)`, [inserted.instruments]);
  });
  await clearPageCache();
});

test("from the market selector to the LSE board and the VOD.L overview (BR-200…206)", async ({ page }) => {
  await page.goto("/market");
  await page.getByRole("navigation", { name: "Chọn thị trường" }).getByRole("link", { name: "EU" }).click();
  await expect(page).toHaveURL(/\/market\/eu\/xetra$/);
  await page.getByRole("navigation", { name: "Chọn sàn" }).getByRole("link", { name: "LSE" }).click();
  await expect(page).toHaveURL(/\/market\/eu\/lse$/);
  await expect(page.getByText(/Kích thước theo giá trị giao dịch/)).toBeVisible();
  await expect(page.getByRole("region", { name: DIGEST }).getByText(NEWS_TITLE)).toBeVisible();

  const board = page.getByRole("region", { name: "Bảng giá" });
  await board.getByRole("button", { name: "Mã" }).click(); // Z to A puts VOD on the first page
  await board.getByRole("link", { name: "VOD", exact: true }).click();

  await expect(page).toHaveURL(/\/symbol\/VOD\.L/);
  await expect(page.getByRole("navigation", { name: "Vị trí" }).getByRole("link", { name: "LSE" })).toHaveAttribute("href", "/market/eu/lse");
  const stats = page.getByRole("region", { name: "Chỉ số chính" });
  await expect(stats.getByText("Tỷ suất cổ tức 12 tháng")).toBeVisible();
  await expect(stats.getByText(/GBX/).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Cùng ngành" }).getByRole("link", { name: "BT-A" })).toBeVisible();
  await expect(page.getByRole("region", { name: DIGEST }).getByText(NEWS_TITLE)).toBeVisible();
});

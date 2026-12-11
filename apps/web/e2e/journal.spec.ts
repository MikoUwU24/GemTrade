// Users `e2e-journal+*@example.test` and their seeded orders/fills/notes stay in the dev DB (same pattern as trading.spec.ts).
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import pg from "pg";

import { specClientHeaders, specClientIp } from "./support/client-ip";
import { createVerifiedUser, signInPage } from "./support/users";

const SPEC_CLIENT_ID = 9;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const BOM = "﻿";
const ORDERS_HEADER = "Mã lệnh,Mã CK,Mua/Bán,Loại,Giá đặt,KL,KL khớp,Trạng thái,Thời gian đặt (VN)";
const QUANTITY = 100;
const BUY_PRICE = 44_500;
const SELL_PRICE = 45_500;
const ISO_DATE_LENGTH = 10;

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

interface SeedFill { readonly side: "buy" | "sell"; readonly price: number; readonly at: string }

/**
 * A base sell must wait for T+2 settlement, so a closed round trip cannot be traded inside one
 * E2E session; the spec seeds the filled orders the matcher would have written.
 */
async function seedRoundTrip(email: string): Promise<void> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT a.id FROM paper_accounts a JOIN users u ON u.id = a.user_id
       WHERE u.email = $1 AND a.kind = 'base' AND a.purpose = 'personal' AND a.status = 'active'`,
      [email],
    );
    const accountId = rows[0]?.id;
    if (accountId === undefined) throw new Error(`No active base account for ${email}; open /trade once to create it.`);
    const fills: readonly SeedFill[] = [
      { side: "buy", price: BUY_PRICE, at: "2030-01-07T03:00:00.000Z" },
      { side: "sell", price: SELL_PRICE, at: "2030-01-09T03:00:00.000Z" },
    ];
    for (const fill of fills) {
      const order = await client.query<{ id: string }>(
        `INSERT INTO orders (account_id, client_order_id, eligible_from, market, placed_at, qty, filled_qty, request_fingerprint,
           side, symbol, trading_date, type, limit_price, hold_price, status)
         VALUES ($1, $2, $3, 'HOSE', $3, $4, $4, $5, $6, 'FPT', $7, 'LO', $8, $9, 'filled') RETURNING id`,
        [accountId, randomUUID(), fill.at, QUANTITY, randomUUID(), fill.side, fill.at.slice(0, ISO_DATE_LENGTH), fill.price,
          fill.side === "buy" ? fill.price : null],
      );
      await client.query(`INSERT INTO fills (order_id, bar_ts, qty, price, fee, tax) VALUES ($1, $2, $3, $4, 0, 0)`,
        [order.rows[0]!.id, fill.at, QUANTITY, fill.price]);
    }
  } finally {
    await client.end();
  }
}

test("journal shows a closed trip, saves a note and downloads the orders CSV (F-27, BR-140…142)", async ({ page }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-journal", clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);
  await page.goto("/journal");
  await expect(page.getByRole("heading", { name: "Nhật ký giao dịch" })).toBeVisible();
  await expect(page.getByText("Chưa có giao dịch khép kín trong giai đoạn này.")).toBeVisible();

  await seedRoundTrip(email);
  await page.reload();
  const trip = page.getByTestId("journal-trip");
  await expect(trip).toHaveCount(1);
  await expect(trip).toContainText("+100.000 ₫");

  await trip.getByRole("button", { name: "Ghi chú" }).click();
  await page.getByLabel(/Lý do vào lệnh/).fill("Phá đỉnh nền giá");
  await page.getByLabel("Nhãn").fill("breakout");
  const saved = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().includes("/note") && response.ok());
  await page.getByRole("button", { name: "Lưu" }).click();
  await saved;
  await expect(trip).toContainText("breakout");

  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Xuất lệnh" }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toMatch(/^gemtrade-orders-[\da-f]{8}-p1\.csv$/);
  const csv = await readFile((await download.path())!, "utf8");
  expect(csv.startsWith(`${BOM}${ORDERS_HEADER}\r\n`)).toBe(true);
  await expect(page.getByText("Còn 9 lượt hôm nay")).toBeVisible();
});

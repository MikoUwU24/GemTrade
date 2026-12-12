import { MARKET_TIME_ZONE, type CSV_EXPORT_KINDS } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { zonedDateTimeParts } from "@gemtrade/trading-core";
import type { Kysely } from "kysely";

import { toCsvLines } from "../csv/csv.js";

export type CsvExportKind = (typeof CSV_EXPORT_KINDS)[number];

const SIDE_LABELS: Readonly<Record<string, string>> = { buy: "Mua", sell: "Bán" };
const STATUS_LABELS: Readonly<Record<string, string>> = {
  open: "Chờ khớp", partially_filled: "Khớp một phần", filled: "Đã khớp", cancelled: "Đã hủy", expired: "Hết hạn",
};

/** `YYYY-MM-DD HH:mm:ss` in Vietnam time; spreadsheets read it as a local date-time. */
function formatVnTime(instant: Date, timeZone: string = MARKET_TIME_ZONE.vn): string {
  const parts = zonedDateTimeParts(instant.getTime(), timeZone);
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

async function ordersCsv(db: Kysely<DB>, accountId: string): Promise<AsyncIterable<string>> {
  const rows = await db.selectFrom("orders")
    .select(["id", "symbol", "side", "type", "limit_price", "qty", "filled_qty", "status", "placed_at"])
    .where("account_id", "=", accountId).orderBy("placed_at").orderBy("id").execute();
  return toCsvLines(
    ["Mã lệnh", "Mã CK", "Mua/Bán", "Loại", "Giá đặt", "KL", "KL khớp", "Trạng thái", "Thời gian đặt (VN)"],
    rows,
    (row) => [row.id, row.symbol, SIDE_LABELS[row.side] ?? row.side, row.type, row.limit_price, row.qty, row.filled_qty,
      STATUS_LABELS[row.status] ?? row.status, formatVnTime(row.placed_at)],
  );
}

async function fillsCsv(db: Kysely<DB>, accountId: string): Promise<AsyncIterable<string>> {
  const rows = await db.selectFrom("fills as f").innerJoin("orders as o", "o.id", "f.order_id")
    .select(["f.order_id", "o.symbol", "o.side", "f.qty", "f.price", "f.fee", "f.tax", "f.bar_ts"])
    .where("o.account_id", "=", accountId).orderBy("f.bar_ts").orderBy("f.id").execute();
  return toCsvLines(
    ["Mã lệnh", "Mã CK", "Mua/Bán", "KL", "Giá", "Phí", "Thuế", "Thời gian khớp (VN)"],
    rows,
    (row) => [row.order_id, row.symbol, SIDE_LABELS[row.side] ?? row.side, row.qty, row.price, row.fee, row.tax, formatVnTime(row.bar_ts)],
  );
}

async function ledgerCsv(db: Kysely<DB>, accountId: string): Promise<AsyncIterable<string>> {
  const rows = await db.selectFrom("ledger_postings as p").innerJoin("ledger_journals as j", "j.id", "p.journal_id")
    .select(["j.occurred_at", "j.kind", "j.ref_type", "j.ref_id", "p.bucket", "p.unit", "p.amount"])
    .where("p.account_id", "=", accountId).orderBy("j.occurred_at").orderBy("p.id").execute();
  return toCsvLines(
    ["Thời gian (VN)", "Loại bút toán", "Loại tham chiếu", "Mã tham chiếu", "Ngăn", "Đơn vị", "Số lượng"],
    rows,
    (row) => [formatVnTime(row.occurred_at), row.kind, row.ref_type, row.ref_id, row.bucket, row.unit, row.amount],
  );
}

const BUILDERS: Readonly<Record<CsvExportKind, (db: Kysely<DB>, accountId: string) => Promise<AsyncIterable<string>>>> = {
  orders: ordersCsv, fills: fillsCsv, ledger: ledgerCsv,
};

export function buildExportCsv(db: Kysely<DB>, input: { readonly kind: CsvExportKind; readonly accountId: string }): Promise<AsyncIterable<string>> {
  return BUILDERS[input.kind](db, input.accountId);
}

import type { DB } from "@gemtrade/db";
import { type Kysely, sql } from "kysely";

export class FuturesMarkBook {
  private readonly prices = new Map<string, number>();

  update(symbol: string, close: number): void {
    this.prices.set(symbol, close);
  }

  marks(): ReadonlyMap<string, number> {
    return new Map(this.prices);
  }
}

export async function seedFuturesMarkBook(db: Kysely<DB>): Promise<FuturesMarkBook> {
  const result = await sql<{ symbol: string; close: string | number }>`
    SELECT i.symbol, latest.close
    FROM instruments i
    INNER JOIN future_details fd ON fd.symbol = i.symbol
    INNER JOIN LATERAL (
      SELECT o.close
      FROM ohlcv_1m o
      WHERE o.symbol = i.symbol
      ORDER BY o.ts DESC
      LIMIT 1
    ) latest ON true
    WHERE i.kind = 'future' AND i.status = 'listed'
  `.execute(db);

  const book = new FuturesMarkBook();
  for (const row of result.rows) {
    book.update(row.symbol, Number(row.close));
  }
  return book;
}

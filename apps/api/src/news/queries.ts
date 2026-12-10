import {
  NEWS_REGION_ACTIVE_DAYS,
  NEWS_REGIONS,
  type NewsItem,
  type NewsLanguage,
  type NewsRegion,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { sql, type Kysely } from "kysely";

const MS_PER_DAY = 86_400_000;

export interface NewsCursor {
  /** Postgres text of published_at (microsecond precision; a JavaScript Date would drop it). */
  readonly publishedAt: string;
  readonly id: string;
}

const PG_TIMESTAMPTZ_TEXT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;

export interface NewsListFilter {
  readonly region: NewsRegion;
  readonly source?: string;
  /** null = no symbol filter; an empty list matches nothing. */
  readonly symbols: readonly string[] | null;
  readonly cursor: NewsCursor | null;
  readonly limit: number;
}

export interface NewsPage {
  readonly items: NewsItem[];
  readonly nextCursor: string | null;
}

function encodeNewsCursor(cursor: NewsCursor): string {
  return Buffer.from(JSON.stringify({ p: cursor.publishedAt, i: cursor.id })).toString("base64url");
}

/** null when the cursor is not one this API issued. */
export function decodeNewsCursor(raw: string): NewsCursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const { p, i } = parsed as { p?: unknown; i?: unknown };
    if (typeof p !== "string" || !PG_TIMESTAMPTZ_TEXT.test(p)) return null;
    if (typeof i !== "string" || !/^\d{1,19}$/.test(i)) return null;
    return { publishedAt: p, id: i };
  } catch {
    return null;
  }
}

function newsQuery(db: Kysely<DB>, filter: NewsListFilter) {
  let query = db
    .selectFrom("news_items as i")
    .innerJoin("news_sources as s", "s.id", "i.source_id")
    .select([
      "i.id",
      "i.region",
      "i.url",
      "i.title",
      "i.summary",
      "i.language",
      "i.published_at",
      "s.id as source_id",
      "s.name as source_name",
      sql<string>`i.published_at::text`.as("published_key"),
      sql<string[]>`coalesce((
        select array_agg(t.symbol order by t.symbol) from news_item_symbols t
        where t.news_id = i.id and t.removed_at is null), '{}')`.as("symbols"),
    ])
    .where("i.region", "=", filter.region)
    .orderBy("i.published_at", "desc")
    .orderBy("i.id", "desc")
    .limit(filter.limit + 1);
  if (filter.source !== undefined) query = query.where("i.source_id", "=", filter.source);
  if (filter.symbols !== null) {
    const symbols = [...filter.symbols];
    query = query.where(({ exists, selectFrom }) =>
      exists(
        selectFrom("news_item_symbols as f")
          .select("f.news_id")
          .whereRef("f.news_id", "=", "i.id")
          .where("f.removed_at", "is", null)
          .where("f.symbol", "in", symbols),
      ),
    );
  }
  if (filter.cursor !== null) {
    const { publishedAt, id } = filter.cursor;
    query = query.where(sql<boolean>`(i.published_at, i.id) < (${publishedAt}::timestamptz, ${id}::bigint)`);
  }
  return query;
}

type NewsRow = Awaited<ReturnType<ReturnType<typeof newsQuery>["execute"]>>[number];

function toNewsItem(row: NewsRow): NewsItem {
  return {
    id: String(row.id),
    source: { id: row.source_id, name: row.source_name },
    region: row.region as NewsRegion,
    url: row.url,
    title: row.title,
    summary: row.summary,
    language: row.language as NewsLanguage,
    publishedAt: new Date(row.published_at).toISOString(),
    symbols: row.symbols,
  };
}

/** Newest first, keyset-paginated on (published_at, id); removed tags are invisible (BR-153). */
export async function listNews(db: Kysely<DB>, filter: NewsListFilter): Promise<NewsPage> {
  if (filter.symbols?.length === 0) return { items: [], nextCursor: null };
  const rows = await newsQuery(db, filter).execute();
  const page = rows.slice(0, filter.limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > filter.limit && last !== undefined
      ? encodeNewsCursor({ publishedAt: last.published_key, id: String(last.id) })
      : null;
  return { items: page.map(toNewsItem), nextCursor };
}

/** BR-164: a region is shown only with an enabled source and an item from the last 7 days. */
export async function listActiveRegions(db: Kysely<DB>, now: Date): Promise<NewsRegion[]> {
  const since = new Date(now.getTime() - NEWS_REGION_ACTIVE_DAYS * MS_PER_DAY);
  const rows = await db
    .selectFrom("news_items as i")
    .innerJoin("news_sources as s", "s.id", "i.source_id")
    .select("i.region")
    .distinct()
    .where("s.enabled", "=", true)
    .where("i.published_at", ">=", since)
    .execute();
  const active = new Set(rows.map((row) => row.region));
  return NEWS_REGIONS.filter((region) => active.has(region));
}

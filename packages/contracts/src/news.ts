import { z } from "zod";

import { marketSymbolSchema } from "./markets.js";

/** News regions (BR-160); only `vn` has enabled sources until BR-166 passes for the others. */
export const NEWS_REGIONS = ["vn", "us", "eu", "jp"] as const;
export const NEWS_LANGUAGES = ["vi", "en", "ja", "de", "fr"] as const;

export const NEWS_PAGE_LIMIT_DEFAULT = 20;
export const NEWS_PAGE_LIMIT_MAX = 50;
/** BR-152: items older than this are purged. */
export const NEWS_RETENTION_DAYS = 90;
/** BR-164: a region tab shows only with an item this recent. */
export const NEWS_REGION_ACTIVE_DAYS = 7;

const SOURCE_ID_MAX_LENGTH = 64;
const CURSOR_MAX_LENGTH = 200;

export const newsRegionSchema = z.enum(NEWS_REGIONS);
export const newsLanguageSchema = z.enum(NEWS_LANGUAGES);

export const newsListQuerySchema = z.object({
  region: newsRegionSchema.default("vn"),
  source: z.string().min(1).max(SOURCE_ID_MAX_LENGTH).optional(),
  symbol: z.string().trim().toUpperCase().pipe(marketSymbolSchema).optional(),
  /** Query strings carry text; only the literal "true" turns the watchlist filter on. */
  watchlist: z.enum(["true", "false"]).optional(),
  cursor: z.string().min(1).max(CURSOR_MAX_LENGTH).optional(),
  limit: z.coerce.number().int().min(1).max(NEWS_PAGE_LIMIT_MAX).default(NEWS_PAGE_LIMIT_DEFAULT),
});

export const newsItemSchema = z.object({
  id: z.string(),
  source: z.object({ id: z.string(), name: z.string() }),
  region: newsRegionSchema,
  /** Absolute web links only: an item URL becomes an href in the web app and the SEO page. */
  url: z.url({ protocol: /^https?$/ }),
  title: z.string().min(1),
  summary: z.string(),
  language: newsLanguageSchema,
  publishedAt: z.iso.datetime({ offset: true }),
  symbols: z.array(z.string()),
});

export const newsListResponseSchema = z.object({
  items: z.array(newsItemSchema),
  nextCursor: z.string().nullable(),
});

export const newsRegionsResponseSchema = z.object({
  regions: z.array(newsRegionSchema),
});

export const newsSourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  region: newsRegionSchema,
  feedUrl: z.url({ protocol: /^https$/ }),
  language: newsLanguageSchema,
  enabled: z.boolean(),
  consecutiveFailures: z.int().nonnegative(),
  lastFetchedAt: z.iso.datetime({ offset: true }).nullable(),
  lastError: z.string().nullable(),
});

export const newsSourcesResponseSchema = z.object({ sources: z.array(newsSourceSchema) });

export const newsSourceUpdateSchema = z.object({ enabled: z.boolean() });

/** BR-161: a company name that tags international news with its symbol. */
export const newsAliasSchema = z.object({
  symbol: z.string(),
  alias: z.string(),
  enabled: z.boolean(),
});

export const newsAliasesQuerySchema = z.object({
  symbol: z.string().trim().toUpperCase().pipe(marketSymbolSchema),
});

export const newsAliasesResponseSchema = z.object({ aliases: z.array(newsAliasSchema) });

export const newsAliasUpdateSchema = z.object({ enabled: z.boolean() });

export type NewsAlias = z.infer<typeof newsAliasSchema>;
export type NewsRegion = z.infer<typeof newsRegionSchema>;
export type NewsLanguage = z.infer<typeof newsLanguageSchema>;
export type NewsListQuery = z.infer<typeof newsListQuerySchema>;
export type NewsItem = z.infer<typeof newsItemSchema>;
export type NewsListResponse = z.infer<typeof newsListResponseSchema>;
export type NewsSource = z.infer<typeof newsSourceSchema>;
export type NewsSourceUpdate = z.infer<typeof newsSourceUpdateSchema>;

import {
  SCREEN_MAX_CONDITIONS,
  SCREEN_PAGE_DEFAULT,
  SCREEN_PAGE_MAX,
  screenConditionSchema,
  screenSortDirectionSchema,
  screenSortFieldSchema,
  type ScreenCondition,
  type ScreenQuery,
} from "@gemtrade/contracts";
import { z } from "zod";
import { DEFAULT_VISIBLE_COLUMNS } from "./screener-fields";

export const SCREENER_SEARCH_DEFAULTS = {
  c: "",
  sort: "market_cap" as const,
  dir: "desc" as const,
  limit: SCREEN_PAGE_DEFAULT,
  offset: 0,
};

export const screenerSearchSchema = z.object({
  // TanStack Router's default search parser auto-parses JSON arrays, so accept either a raw string or parsed array.
  c: z
    .preprocess(
      (value) => (typeof value === "string" ? value : Array.isArray(value) ? JSON.stringify(value) : ""),
      z.string(),
    )
    .catch(SCREENER_SEARCH_DEFAULTS.c)
    .default(SCREENER_SEARCH_DEFAULTS.c),
  sort: screenSortFieldSchema.catch(SCREENER_SEARCH_DEFAULTS.sort).default(SCREENER_SEARCH_DEFAULTS.sort),
  dir: screenSortDirectionSchema.catch(SCREENER_SEARCH_DEFAULTS.dir).default(SCREENER_SEARCH_DEFAULTS.dir),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(SCREEN_PAGE_MAX)
    .catch(SCREENER_SEARCH_DEFAULTS.limit)
    .default(SCREENER_SEARCH_DEFAULTS.limit),
  offset: z.coerce
    .number()
    .int()
    .min(0)
    .catch(SCREENER_SEARCH_DEFAULTS.offset)
    .default(SCREENER_SEARCH_DEFAULTS.offset),
});

export type ScreenerSearchParams = z.infer<typeof screenerSearchSchema>;

const conditionsArraySchema = z.array(screenConditionSchema).max(SCREEN_MAX_CONDITIONS);

function parseConditionsParameter(raw: string): ScreenCondition[] {
  if (raw.trim().length === 0) return [];
  try {
    const parsed = conditionsArraySchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function searchToScreenQuery(search: ScreenerSearchParams): ScreenQuery {
  return {
    conditions: parseConditionsParameter(search.c),
    sort: { field: search.sort, direction: search.dir },
    columns: [...DEFAULT_VISIBLE_COLUMNS],
    limit: search.limit,
    offset: search.offset,
  };
}

export function screenQueryToSearch(query: ScreenQuery): ScreenerSearchParams {
  return {
    c: query.conditions.length > 0 ? JSON.stringify(query.conditions) : "",
    sort: query.sort.field,
    dir: query.sort.direction,
    limit: query.limit,
    offset: query.offset,
  };
}

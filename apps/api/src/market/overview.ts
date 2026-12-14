import {
  MARKET_TIME_ZONE,
  VOLUME_SPIKES_MAX,
  type MarketGroup,
  type MarketMetaResponse,
  type VolumeSpikesResponse,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { zonedDateTimeParts } from "@gemtrade/trading-core";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import { readValkeyQuotes, resolveGroupSymbols, vnTradingDate, type WarnLogger } from "./quotes.js";
import { TtlCache } from "./ttl-cache.js";

const SESSION_OPEN_MINUTES = 540; // 09:00
const SESSION_LAST_MARK_MINUTES = 345; // 14:45
const MARK_STEP_MINUTES = 5;
const MINUTES_PER_HOUR = 60;
const META_TTL_MS = 600_000; // 10 minutes
/** BR-120: the overview refreshes at most every 5 seconds. */
const SPIKES_TTL_MS = 5_000;
const RATIO_DECIMALS = 100;

export interface OverviewDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
  readonly log: WarnLogger;
}

/** Minutes since 09:00 in `timeZone` rounded down to 5, or null outside 09:00–14:49. */
export function sessionMark(now: Date, timeZone: string = MARKET_TIME_ZONE.vn): number | null {
  const parts = zonedDateTimeParts(now.getTime(), timeZone);
  const localMinutes = Number(parts.hour) * MINUTES_PER_HOUR + Number(parts.minute);
  const sinceOpen = localMinutes - SESSION_OPEN_MINUTES;
  if (sinceOpen < 0 || sinceOpen >= SESSION_LAST_MARK_MINUTES + MARK_STEP_MINUTES) return null;
  return Math.floor(sinceOpen / MARK_STEP_MINUTES) * MARK_STEP_MINUTES;
}

/** Industry and issue shares per symbol for the heatmap (S12 R7); null when no company profile. */
async function loadMarketMeta(db: Kysely<DB>, group: MarketGroup): Promise<MarketMetaResponse> {
  const symbols = await resolveGroupSymbols(db, group, undefined);
  if (symbols.length === 0) return { symbols: [] };
  const rows = await db
    .selectFrom("company_profiles")
    .select(["symbol", "industry", "issue_shares"])
    .where("symbol", "in", symbols)
    .execute();
  const bySymbol = new Map(rows.map((row) => [row.symbol, row]));
  return {
    symbols: symbols.map((symbol) => {
      const row = bySymbol.get(symbol);
      return { symbol, industry: row?.industry ?? null, issueShares: row?.issue_shares ?? null };
    }),
  };
}

/** Symbols whose session volume is at least k × their 20-session average at the same mark (R8). */
async function computeVolumeSpikes(
  deps: OverviewDeps,
  input: { readonly group: MarketGroup; readonly k: number },
): Promise<VolumeSpikesResponse> {
  const now = deps.clock();
  const mark = sessionMark(now);
  if (mark === null) return { asOfMark: null, spikes: [] };
  const today = vnTradingDate(now);
  const symbols = await resolveGroupSymbols(deps.db, input.group, undefined);
  if (symbols.length === 0) return { asOfMark: mark, spikes: [] };
  const profiles = await deps.db
    .selectFrom("volume_profiles")
    .select(["symbol", "avg_cum_volume"])
    .where("symbol", "in", symbols)
    .where("minute_of_session", "=", mark)
    .where("avg_cum_volume", ">", 0)
    .execute();
  const quotes = await readValkeyQuotes(deps.redis, profiles.map((row) => row.symbol), deps.log);
  const spikes = profiles.flatMap((row) => {
    const quote = quotes.get(row.symbol);
    // On a weekend or holiday quote:{sym} still holds the last session's full-day volume.
    if (quote === undefined || vnTradingDate(new Date(quote.ts)) !== today) return [];
    const volume = quote.vol;
    const ratio = volume / row.avg_cum_volume;
    if (ratio < input.k) return [];
    return [{ symbol: row.symbol, ratio: Math.round(ratio * RATIO_DECIMALS) / RATIO_DECIMALS, volume, averageVolume: row.avg_cum_volume }];
  });
  spikes.sort((first, second) => second.ratio - first.ratio);
  return { asOfMark: mark, spikes: spikes.slice(0, VOLUME_SPIKES_MAX) };
}

/** Per-key in-process caches: meta for 10 minutes, spikes for 5 seconds. */
export class OverviewCaches {
  private readonly meta = new Map<string, TtlCache<MarketMetaResponse>>();
  private readonly spikes = new Map<string, TtlCache<VolumeSpikesResponse>>();

  constructor(private readonly deps: OverviewDeps) {}

  async readMeta(group: MarketGroup): Promise<MarketMetaResponse> {
    let cache = this.meta.get(group);
    if (cache === undefined) {
      cache = new TtlCache({ ttlMs: META_TTL_MS, clock: this.deps.clock, load: () => loadMarketMeta(this.deps.db, group) });
      this.meta.set(group, cache);
    }
    return cache.read();
  }

  async readSpikes(input: { readonly group: MarketGroup; readonly k: number }): Promise<VolumeSpikesResponse> {
    const key = `${input.group}:${String(input.k)}`;
    let cache = this.spikes.get(key);
    if (cache === undefined) {
      cache = new TtlCache({ ttlMs: SPIKES_TTL_MS, clock: this.deps.clock, load: () => computeVolumeSpikes(this.deps, input) });
      this.spikes.set(key, cache);
    }
    return cache.read();
  }
}

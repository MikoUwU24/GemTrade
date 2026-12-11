import { z } from "zod";

/** BR-121: top lists only count symbols with at least this traded value in the session. */
export const TOP_MOVER_MIN_VALUE_VND = 1_000_000_000;
/** §17.3 volume spike: session volume at least k × its 20-session average at the same time of day. */
export const VOLUME_SPIKE_K = 2;
export const VOLUME_SPIKE_K_MAX = 10;
export const VOLUME_SPIKES_MAX = 20;

export const MARKET_GROUPS = ["HOSE", "HNX", "UPCOM", "VN30"] as const;
export const marketGroupSchema = z.enum(MARKET_GROUPS);

export const marketMetaQuerySchema = z.object({ group: marketGroupSchema });

export const marketMetaResponseSchema = z.object({
  symbols: z.array(
    z.object({
      symbol: z.string(),
      industry: z.string().nullable(),
      issueShares: z.int().nonnegative().nullable(),
    }),
  ),
});

export const volumeSpikesQuerySchema = z.object({
  group: marketGroupSchema,
  k: z.coerce.number().min(1).max(VOLUME_SPIKE_K_MAX).default(VOLUME_SPIKE_K),
});

export const volumeSpikesResponseSchema = z.object({
  /** Minutes since 09:00 VN, rounded down to 5; null outside the session. */
  asOfMark: z.int().nonnegative().nullable(),
  spikes: z.array(
    z.object({
      symbol: z.string(),
      ratio: z.number().nonnegative(),
      volume: z.int().nonnegative(),
      averageVolume: z.int().nonnegative(),
    }),
  ),
});

export type MarketGroup = z.infer<typeof marketGroupSchema>;
export type MarketMetaResponse = z.infer<typeof marketMetaResponseSchema>;
export type VolumeSpikesQuery = z.infer<typeof volumeSpikesQuerySchema>;
export type VolumeSpikesResponse = z.infer<typeof volumeSpikesResponseSchema>;

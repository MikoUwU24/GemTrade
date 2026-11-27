import {
  barEventSchema,
  quoteSchema,
  type Channel,
  type ServerMessage,
} from "@gemtrade/contracts";
import type { Redis } from "ioredis";

const QUOTE_PREFIX = "q:";
const IDX_PREFIX = "idx:";
const BAR_PREFIX = "bar:";
const BAR_SUFFIX = ":1m";

function hashKeyForChannel(channel: Channel): { key: string; kind: "quote" | "bar" } | null {
  if (channel.startsWith(QUOTE_PREFIX)) {
    return { key: `quote:${channel.slice(QUOTE_PREFIX.length)}`, kind: "quote" };
  }
  if (channel.startsWith(IDX_PREFIX)) {
    return { key: `quote:${channel.slice(IDX_PREFIX.length)}`, kind: "quote" };
  }
  if (channel.startsWith(BAR_PREFIX) && channel.endsWith(BAR_SUFFIX)) {
    const symbol = channel.slice(BAR_PREFIX.length, -BAR_SUFFIX.length);
    return { key: `bar1m:${symbol}`, kind: "bar" };
  }
  return null;
}

export async function loadChannelSnapshots(
  redis: Redis,
  channels: readonly Channel[],
): Promise<ServerMessage[]> {
  if (channels.length === 0 || typeof redis.pipeline !== "function") return [];
  const lookups: Array<{ readonly channel: Channel; readonly kind: "quote" | "bar" }> = [];
  const pipe = redis.pipeline();
  for (const channel of channels) {
    const target = hashKeyForChannel(channel);
    if (target === null) continue;
    lookups.push({ channel, kind: target.kind });
    pipe.hget(target.key, "json");
  }
  if (lookups.length === 0) return [];
  const results = await pipe.exec();
  const frames: ServerMessage[] = [];
  for (let index = 0; index < lookups.length; index += 1) {
    const lookup = lookups[index];
    const raw = results?.[index]?.[1];
    if (lookup === undefined || typeof raw !== "string") continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (lookup.kind === "quote") {
        const quote = quoteSchema.safeParse(parsed);
        if (quote.success) frames.push({ t: "snap", ch: lookup.channel, d: quote.data });
      } else {
        const bar = barEventSchema.safeParse(parsed);
        if (bar.success) frames.push({ t: "snap", ch: lookup.channel, d: bar.data });
      }
    } catch {
      // Ignore corrupt snapshot JSON in Valkey.
    }
  }
  return frames;
}

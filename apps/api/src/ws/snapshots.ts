import {
  barEventSchema,
  quoteSchema,
  type Channel,
  type ServerMessage,
} from "@gemtrade/contracts";
import type { FastifyBaseLogger } from "fastify";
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

function parseStoredJson(raw: string, context: { readonly channel: Channel; readonly log: WarnLogger }): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    context.log.warn({ err: error, channel: context.channel }, "ws: corrupt snapshot JSON in Valkey; snap skipped");
    return undefined;
  }
}

export type WarnLogger = Pick<FastifyBaseLogger, "warn">;

export async function loadChannelSnapshots(
  redis: Pick<Redis, "pipeline">,
  channels: readonly Channel[],
  log: WarnLogger,
): Promise<ServerMessage[]> {
  if (channels.length === 0) return [];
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
    const parsed = parseStoredJson(raw, { channel: lookup.channel, log });
    if (parsed === undefined) continue;
    const checked = lookup.kind === "quote" ? quoteSchema.safeParse(parsed) : barEventSchema.safeParse(parsed);
    if (checked.success) {
      frames.push({ t: "snap", ch: lookup.channel, d: checked.data });
    } else {
      log.warn({ channel: lookup.channel }, "ws: snapshot in Valkey does not match its schema; snap skipped");
    }
  }
  return frames;
}

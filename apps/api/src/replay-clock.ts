import { sysMessageSchema } from "@gemtrade/contracts";
import type { ReplayMarketClock } from "@gemtrade/trading-core";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";

const SYS_SESSION_CHANNEL = "sys:session";

export async function attachReplayClock(input: {
  readonly clock: ReplayMarketClock;
  readonly connection: Pick<Redis, "subscribe" | "on">;
  readonly log?: Pick<FastifyBaseLogger, "warn">;
}): Promise<void> {
  input.connection.on("message", (channel: string, raw: string) => {
    if (channel !== SYS_SESSION_CHANNEL) return;
    try {
      const parsed = sysMessageSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        input.log?.warn({ raw }, "invalid sys:session message for replay clock");
        return;
      }
      input.clock.advanceTo(parsed.data.ts);
    } catch (error) {
      input.log?.warn({ err: error, raw }, "malformed sys:session JSON for replay clock");
    }
  });
  await input.connection.subscribe(SYS_SESSION_CHANNEL);
}

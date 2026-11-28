import type { WorkerLogger } from "./publish.js";

/**
 * Live-mode settlement check. A rejection is logged here: inside setInterval it
 * would otherwise be an unhandled rejection, which terminates Node and the
 * worker has no supervisor (Ruling 17).
 */
export function startSettlementTimer(deps: {
  readonly settlement: { onMarketTime(now: Date): Promise<void> };
  readonly now: () => Date;
  readonly log: WorkerLogger;
  readonly intervalMs: number;
}): ReturnType<typeof setInterval> {
  return setInterval(() => {
    deps.settlement.onMarketTime(deps.now()).catch((error: unknown) => {
      deps.log.error({ err: error }, "settlement check failed; retrying on the next interval");
    });
  }, deps.intervalMs);
}

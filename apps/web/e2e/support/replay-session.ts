import { foreignSubscribers } from "./subscribers";
import { valkeyCommands } from "./valkey";

const POLL_MS = 100;
const WAIT_TIMEOUT_MS = 10_000;
const MIN_SESSION_SUBSCRIBERS = 2;
const STREAM_SETTLE_TIMEOUT_MS = 15_000;

/** Waits until the api and the worker both subscribe to `sys:session`, so the replay clock reaches them. */
export async function waitForSessionSubscribers(db: number): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const raw = await valkeyCommands([["PUBSUB", "NUMSUB", "sys:session"]], { db });
    const match = /\r\n:(\d+)\r\n/.exec(raw);
    if (match && Number(match[1]) >= MIN_SESSION_SUBSCRIBERS) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error("Timed out waiting for >= 2 subscribers on sys:session");
}

/** Pub/sub is shared by every db, so a dev api/worker elsewhere would also react to the replay clock. */
export async function assertNoForeignSubscribers(db: number): Promise<void> {
  const clients = await valkeyCommands([["CLIENT", "LIST"]], { db });
  const foreign = foreignSubscribers(clients, db);
  if (foreign.length > 0) {
    throw new Error(
      `Valkey pub/sub has subscribers outside db ${String(db)}: ${foreign.join("; ")}. ` +
        "Stop the dev api/worker/processor (pub/sub is shared by every db) and rerun.",
    );
  }
}

export async function publishReplayClock(db: number, tsMs: number): Promise<void> {
  await valkeyCommands([["PUBLISH", "sys:session", JSON.stringify({ v: 1, kind: "clock", ts: tsMs })]], { db });
}

/** True once the consumer group has read and acknowledged every entry added to `stream`. */
async function isStreamDrained(db: number, input: { readonly stream: string; readonly group: string }): Promise<boolean> {
  const raw = await valkeyCommands([["XINFO", "GROUPS", input.stream]], { db });
  const groupBlock = raw.slice(raw.indexOf(`\r\n${input.group}\r\n`));
  const pending = /\r\npending\r\n:(\d+)/.exec(groupBlock);
  const lag = /\r\nlag\r\n:(\d+)/.exec(groupBlock);
  return pending !== null && Number(pending[1]) === 0 && lag !== null && Number(lag[1]) === 0;
}

/** Waits for the worker to finish a bar so a "stays pending" assertion cannot pass before it was looked at. */
export async function waitForStreamDrained(
  db: number,
  input: { readonly stream: string; readonly group: string },
): Promise<void> {
  const deadline = Date.now() + STREAM_SETTLE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await isStreamDrained(db, input)) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`Consumer group ${input.group} did not drain ${input.stream} in time`);
}

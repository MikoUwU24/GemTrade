import type { DB } from "@gemtrade/db";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import type { AppDeps } from "../app.js";
import type { MailMessage, Mailer } from "../mail/mailer.js";
import type { SubscriberConnection } from "../ws/market-subscriber.js";

/** Records mail instead of sending it; `failing` simulates an SMTP outage. */
export class FakeMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  failing = false;

  async send(message: MailMessage): Promise<void> {
    if (this.failing) throw new Error("FakeMailer is set to fail: simulated SMTP outage");
    this.sent.push(message);
  }

  lastTokenFor(path: string): string {
    const last = this.sent.at(-1);
    const match = last?.text.match(new RegExp(String.raw`${path}\?token=([\w-]+)`));
    if (match?.[1] === undefined) throw new Error(`No ${path} link in the last recorded mail`);
    return match[1];
  }
}

export class FakeClock {
  constructor(private current: Date) {}

  readonly now = (): Date => this.current;

  advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

/** Subscriber stand-in for tests that never open a WebSocket. */
export function inertSubscriber(): SubscriberConnection {
  return {
    on: () => inertConnection,
    subscribe: async () => 0,
    unsubscribe: async () => 0,
  } as unknown as SubscriberConnection;
}

const inertConnection = {} as Redis;

/** Deps for tests whose requests carry no session cookie and never reach Valkey. */
export function guestOnlyAppDeps(db: Kysely<DB>): AppDeps {
  return {
    db,
    redis: {} as Redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => new Date("2026-11-24T03:00:00Z"),
    appOrigin: "http://localhost:5173",
  };
}

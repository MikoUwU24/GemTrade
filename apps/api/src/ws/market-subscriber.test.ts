import { describe, expect, it } from "vitest";

import { MarketSubscriber, type SubscriberConnection } from "./market-subscriber.js";

function fakeConnection(options: { failSubscribes: number }) {
  const subscribeCalls: string[] = [];
  const unsubscribeCalls: string[] = [];
  let remainingFailures = options.failSubscribes;
  const connection = {
    on: () => connection,
    subscribe: async (channel: string) => {
      subscribeCalls.push(channel);
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw new Error("simulated Valkey outage");
      }
      return 1;
    },
    unsubscribe: async (channel: string) => {
      unsubscribeCalls.push(channel);
      return 0;
    },
  };
  return { connection: connection as unknown as SubscriberConnection, subscribeCalls, unsubscribeCalls };
}

const listener = () => undefined;

describe("MarketSubscriber failed SUBSCRIBE (C-4 / I-2)", () => {
  it("rejects with the channel in the message and releases the ref so the next subscribe retries", async () => {
    const { connection, subscribeCalls, unsubscribeCalls } = fakeConnection({ failSubscribes: 1 });
    const subscriber = new MarketSubscriber(connection);

    await expect(subscriber.subscribe("q:FPT", listener)).rejects.toThrow("Valkey SUBSCRIBE q:FPT failed");
    await subscriber.subscribe("q:FPT", listener);
    expect(subscribeCalls).toEqual(["q:FPT", "q:FPT"]);

    await subscriber.unsubscribe("q:FPT", listener);
    expect(unsubscribeCalls).toEqual(["q:FPT"]);
  });

  it("fails start() loudly when sys:session cannot be subscribed", async () => {
    const { connection } = fakeConnection({ failSubscribes: 1 });
    await expect(new MarketSubscriber(connection).start(listener)).rejects.toThrow("sys:session");
  });
});

import type { Redis } from "ioredis";

import { ChannelReferenceCounter } from "./core/connection-registry.js";

export const SYS_SESSION_CHANNEL = "sys:session";

export type ChannelListener = (channel: string, rawPayload: string) => void;

export class MarketSubscriber {
  private readonly refCounter = new ChannelReferenceCounter();
  private readonly listeners = new Map<string, Set<ChannelListener>>();
  private started = false;
  private readonly subscriber: Redis;

  constructor(subscriber: Redis) {
    this.subscriber = subscriber;
  }

  async start(onSysMessage: ChannelListener): Promise<void> {
    if (this.started || typeof this.subscriber.on !== "function") return;
    this.started = true;
    this.subscriber.on("message", (channel: string, message: string) => {
      if (channel === SYS_SESSION_CHANNEL) {
        onSysMessage(channel, message);
      }
      const handlers = this.listeners.get(channel);
      if (!handlers) return;
      for (const handler of handlers) {
        handler(channel, message);
      }
    });
    if (typeof this.subscriber.subscribe === "function") {
      try {
        await this.subscriber.subscribe(SYS_SESSION_CHANNEL);
      } catch {
        // Ignore subscribe failure during shutdown or test stand-ins.
      }
    }
  }

  async subscribe(channel: string, listener: ChannelListener): Promise<void> {
    let channelListeners = this.listeners.get(channel);
    if (!channelListeners) {
      channelListeners = new Set();
      this.listeners.set(channel, channelListeners);
    }
    if (channelListeners.has(listener)) return;
    channelListeners.add(listener);
    if (this.refCounter.acquire(channel) && typeof this.subscriber.subscribe === "function") {
      try {
        await this.subscriber.subscribe(channel);
      } catch {
        // Ignore subscribe failure if Valkey connection is closing.
      }
    }
  }

  async unsubscribe(channel: string, listener: ChannelListener): Promise<void> {
    const channelListeners = this.listeners.get(channel);
    if (!channelListeners || !channelListeners.delete(listener)) return;
    if (channelListeners.size === 0) {
      this.listeners.delete(channel);
    }
    if (this.refCounter.release(channel) && typeof this.subscriber.unsubscribe === "function") {
      try {
        await this.subscriber.unsubscribe(channel);
      } catch {
        // Ignore unsubscribe failure if Valkey connection is already closed.
      }
    }
  }
}

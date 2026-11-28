import type { Redis } from "ioredis";

import { ChannelReferenceCounter } from "./core/connection-registry.js";

export const SYS_SESSION_CHANNEL = "sys:session";

export type ChannelListener = (channel: string, rawPayload: string) => void;

/** The narrow slice of an ioredis connection in subscriber mode that this class uses. */
export type SubscriberConnection = Pick<Redis, "on" | "subscribe" | "unsubscribe">;

export class MarketSubscriber {
  private readonly refCounter = new ChannelReferenceCounter();
  private readonly listeners = new Map<string, Set<ChannelListener>>();
  private started = false;
  private readonly subscriber: SubscriberConnection;

  constructor(subscriber: SubscriberConnection) {
    this.subscriber = subscriber;
  }

  async start(onSysMessage: ChannelListener): Promise<void> {
    if (this.started) return;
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
    try {
      await this.subscriber.subscribe(SYS_SESSION_CHANNEL);
    } catch (error) {
      throw new Error(`Valkey SUBSCRIBE ${SYS_SESSION_CHANNEL} failed; check VALKEY_URL and that Valkey is up`, {
        cause: error,
      });
    }
  }

  /** Rejects when Valkey refuses the SUBSCRIBE; the listener and its ref are released first. */
  async subscribe(channel: string, listener: ChannelListener): Promise<void> {
    let channelListeners = this.listeners.get(channel);
    if (!channelListeners) {
      channelListeners = new Set();
      this.listeners.set(channel, channelListeners);
    }
    if (channelListeners.has(listener)) return;
    channelListeners.add(listener);
    if (!this.refCounter.acquire(channel)) return;
    try {
      await this.subscriber.subscribe(channel);
    } catch (error) {
      this.detach(channel, listener);
      throw new Error(`Valkey SUBSCRIBE ${channel} failed`, { cause: error });
    }
  }

  async unsubscribe(channel: string, listener: ChannelListener): Promise<void> {
    if (!this.detach(channel, listener)) return;
    try {
      await this.subscriber.unsubscribe(channel);
    } catch (error) {
      throw new Error(`Valkey UNSUBSCRIBE ${channel} failed`, { cause: error });
    }
  }

  /** Drops the listener and its ref; true when it was the channel's last reference. */
  private detach(channel: string, listener: ChannelListener): boolean {
    const channelListeners = this.listeners.get(channel);
    if (!channelListeners || !channelListeners.delete(listener)) return false;
    if (channelListeners.size === 0) {
      this.listeners.delete(channel);
    }
    return this.refCounter.release(channel);
  }
}

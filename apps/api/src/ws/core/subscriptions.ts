import {
  channelSchema,
  MAX_CHANNELS_PER_CONNECTION,
  type Channel,
  type WsErrorCode,
} from "@gemtrade/contracts";

const USER_PREFIX = "user:";

export interface RejectedChannel {
  readonly channel: string;
  readonly code: WsErrorCode;
}

export interface AddChannelsResult {
  readonly added: Channel[];
  readonly rejected: RejectedChannel[];
}

export interface ClientSubscriptionsOptions {
  readonly userId: string | null;
  readonly maxChannels?: number;
}

export class ClientSubscriptions {
  private readonly channels = new Set<Channel>();
  private userId: string | null;
  private readonly maxChannels: number;

  constructor(options: ClientSubscriptionsOptions = { userId: null }) {
    this.userId = options.userId;
    this.maxChannels = options.maxChannels ?? MAX_CHANNELS_PER_CONNECTION;
  }

  get size(): number {
    return this.channels.size;
  }

  setUserId(userId: string | null): Channel[] {
    this.userId = userId;
    if (userId !== null) return [];
    const dropped: Channel[] = [];
    for (const channel of this.channels) {
      if (channel.startsWith(USER_PREFIX)) {
        this.channels.delete(channel);
        dropped.push(channel);
      }
    }
    return dropped;
  }

  has(channel: string): boolean {
    return this.channels.has(channel);
  }

  list(): Channel[] {
    return [...this.channels];
  }

  add(requested: readonly string[]): AddChannelsResult {
    const added: Channel[] = [];
    const rejected: RejectedChannel[] = [];
    for (const candidate of requested) {
      const parsed = channelSchema.safeParse(candidate);
      if (!parsed.success || !this.isAuthorizedChannel(parsed.data)) {
        rejected.push({ channel: candidate, code: "bad_channel" });
        continue;
      }
      const channel = parsed.data;
      if (this.channels.has(channel)) continue;
      if (this.channels.size >= this.maxChannels) {
        rejected.push({ channel, code: "too_many_channels" });
        continue;
      }
      this.channels.add(channel);
      added.push(channel);
    }
    return { added, rejected };
  }

  remove(requested: readonly string[]): Channel[] {
    const removed: Channel[] = [];
    for (const channel of requested) {
      if (this.channels.delete(channel)) {
        removed.push(channel);
      }
    }
    return removed;
  }

  private isAuthorizedChannel(channel: Channel): boolean {
    if (!channel.startsWith(USER_PREFIX)) return true;
    if (this.userId === null) return false;
    return channel.slice(USER_PREFIX.length) === this.userId;
  }
}

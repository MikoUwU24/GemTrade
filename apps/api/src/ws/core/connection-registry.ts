export const MAX_CONNECTIONS_PER_USER = 5;

export class ConnectionRegistry {
  private readonly counts = new Map<string, number>();
  private readonly maxPerKey: number;

  constructor(maxPerKey = MAX_CONNECTIONS_PER_USER) {
    this.maxPerKey = maxPerKey;
  }

  tryOpen(key: string): boolean {
    const current = this.counts.get(key) ?? 0;
    if (current >= this.maxPerKey) return false;
    this.counts.set(key, current + 1);
    return true;
  }

  close(key: string): void {
    const current = this.counts.get(key) ?? 0;
    if (current <= 1) {
      this.counts.delete(key);
      return;
    }
    this.counts.set(key, current - 1);
  }
}

export class ChannelReferenceCounter {
  private readonly counts = new Map<string, number>();

  acquire(channel: string): boolean {
    const current = this.counts.get(channel) ?? 0;
    this.counts.set(channel, current + 1);
    return current === 0;
  }

  release(channel: string): boolean {
    const current = this.counts.get(channel);
    if (current === undefined) return false;
    if (current <= 1) {
      this.counts.delete(channel);
      return true;
    }
    this.counts.set(channel, current - 1);
    return false;
  }
}

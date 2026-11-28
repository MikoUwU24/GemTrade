export interface TtlCacheOptions<T> {
  readonly ttlMs: number;
  readonly clock: () => Date;
  readonly load: () => Promise<T>;
}

/**
 * Single-value in-process cache: concurrent callers share one in-flight load, a failed load is not
 * cached (the next call retries), and a value is reused until `ttlMs` has passed on the injected clock.
 */
export class TtlCache<T> {
  private readonly options: TtlCacheOptions<T>;
  private cached: { readonly value: T; readonly loadedAtMs: number } | null = null;
  private inFlight: Promise<T> | null = null;

  constructor(options: TtlCacheOptions<T>) {
    this.options = options;
  }

  async read(): Promise<T> {
    const nowMs = this.options.clock().getTime();
    if (this.cached !== null && nowMs - this.cached.loadedAtMs < this.options.ttlMs) return this.cached.value;
    this.inFlight ??= this.reload(nowMs);
    return this.inFlight;
  }

  private async reload(nowMs: number): Promise<T> {
    try {
      const value = await this.options.load();
      this.cached = { value, loadedAtMs: nowMs };
      return value;
    } finally {
      this.inFlight = null;
    }
  }
}

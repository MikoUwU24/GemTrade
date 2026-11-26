const DEFAULT_RATE_PER_SECOND = 20;
const DEFAULT_BURST = 20;
const MILLISECONDS_PER_SECOND = 1000;

export class TokenBucket {
  private tokens: number;
  private lastRefillMs: number | null = null;
  private readonly ratePerSecond: number;
  private readonly burst: number;

  constructor(ratePerSecond = DEFAULT_RATE_PER_SECOND, burst = DEFAULT_BURST) {
    this.ratePerSecond = ratePerSecond;
    this.burst = burst;
    this.tokens = burst;
  }

  take(nowMs: number): boolean {
    if (this.lastRefillMs !== null && nowMs > this.lastRefillMs) {
      const elapsedSeconds = (nowMs - this.lastRefillMs) / MILLISECONDS_PER_SECOND;
      this.tokens = Math.min(this.burst, this.tokens + elapsedSeconds * this.ratePerSecond);
    }
    this.lastRefillMs = nowMs;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

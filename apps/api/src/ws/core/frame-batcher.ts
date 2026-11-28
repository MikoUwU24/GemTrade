import type { BarEvent, Channel, Quote, ServerMessage } from "@gemtrade/contracts";

const DEFAULT_INTERVAL_MS = 1000;

export class FrameBatcher {
  private readonly pendingQuotes = new Map<string, Quote>();
  private readonly pendingOpenBars = new Map<Channel, BarEvent>();
  private readonly closedBars: Array<{ readonly channel: Channel; readonly event: BarEvent }> = [];
  private lastQuoteDrainMs: number | null = null;
  private readonly lastBarDrainMs = new Map<Channel, number>();
  private readonly intervalMs: number;

  constructor(intervalMs = DEFAULT_INTERVAL_MS) {
    this.intervalMs = intervalMs;
  }

  pushQuote(quote: Quote): void {
    this.pendingQuotes.set(quote.sym, quote);
  }

  pushBar(channel: Channel, event: BarEvent): void {
    if (event.closed) {
      this.pendingOpenBars.delete(channel);
      this.closedBars.push({ channel, event });
      return;
    }
    this.pendingOpenBars.set(channel, event);
  }

  drain(nowMs: number): ServerMessage[] {
    const frames: ServerMessage[] = [];
    if (
      this.pendingQuotes.size > 0 &&
      (this.lastQuoteDrainMs === null || nowMs - this.lastQuoteDrainMs >= this.intervalMs)
    ) {
      const rows = [...this.pendingQuotes.values()].map(
        (quote) => [quote.sym, quote.px, quote.chg, quote.chgPct, quote.vol] as [string, number, number, number, number],
      );
      this.pendingQuotes.clear();
      this.lastQuoteDrainMs = nowMs;
      frames.push({ t: "q", ts: nowMs, d: rows });
    }

    while (this.closedBars.length > 0) {
      const closedItem = this.closedBars.shift();
      if (closedItem !== undefined) {
        this.lastBarDrainMs.set(closedItem.channel, nowMs);
        frames.push({
          t: "bar",
          ch: closedItem.channel,
          b: closedItem.event.b,
          closed: true,
        });
      }
    }

    for (const [channel, event] of this.pendingOpenBars) {
      const lastMs = this.lastBarDrainMs.get(channel);
      if (lastMs === undefined || nowMs - lastMs >= this.intervalMs) {
        this.pendingOpenBars.delete(channel);
        this.lastBarDrainMs.set(channel, nowMs);
        frames.push({
          t: "bar",
          ch: channel,
          b: event.b,
          closed: false,
        });
      }
    }
    return frames;
  }
}

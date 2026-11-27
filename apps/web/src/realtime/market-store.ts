import {
  barEventSchema,
  quoteSchema,
  type Bar1m,
  type Quote,
  type SessionPhase,
} from "@gemtrade/contracts";

export type QuoteTupleRow = readonly [string, number, number, number, number];

export interface LiveBarState {
  readonly b: Bar1m;
  readonly closed: boolean;
}

export interface SessionState {
  readonly phase: SessionPhase;
  readonly source?: string | undefined;
  readonly lastFrameTs?: number | undefined;
  readonly delayMs?: number | undefined;
}

export interface MarketStore {
  seedQuotes(quotes: readonly Quote[]): void;
  applySnap(channel: string, data: unknown): void;
  applyQ(ts: number, rows: readonly QuoteTupleRow[]): void;
  applyBar(channel: string, bar: Bar1m, closed: boolean): void;
  applySession(update: Partial<SessionState>): void;
  getQuote(symbol: string): Quote | undefined;
  getBar(symbol: string): LiveBarState | undefined;
  getSession(): SessionState;
  subscribe(symbol: string, callback: () => void): () => void;
  subscribeBar(symbol: string, callback: () => void): () => void;
  subscribeSession(callback: () => void): () => void;
}

const QUOTE_PREFIX = "q:";
const IDX_PREFIX = "idx:";
const BAR_PREFIX = "bar:";
const BAR_SUFFIX = ":1m";

function notifySet(listeners: Set<() => void> | undefined): void {
  if (!listeners) return;
  for (const listener of listeners) {
    listener();
  }
}

function addListener(
  map: Map<string, Set<() => void>>,
  key: string,
  callback: () => void,
): () => void {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(callback);
  return () => {
    set.delete(callback);
    if (set.size === 0) map.delete(key);
  };
}

function mergeQuoteRow(
  existing: Quote | undefined,
  row: QuoteTupleRow,
  context: { readonly ts: number; readonly phase: SessionPhase },
): Quote {
  const [sym, px, chg, chgPct, vol] = row;
  if (existing !== undefined) {
    return {
      ...existing,
      ts: context.ts,
      px,
      chg,
      chgPct,
      vol,
      high: existing.high > 0 ? Math.max(existing.high, px) : px,
      low: existing.low > 0 ? Math.min(existing.low, px) : px,
      open: existing.open > 0 ? existing.open : px,
    };
  }
  return {
    v: 1,
    sym,
    ts: context.ts,
    px,
    ref: px - chg,
    ceil: 0,
    floor: 0,
    open: px,
    high: px,
    low: px,
    chg,
    chgPct,
    vol,
    bid: [],
    ask: [],
    session: context.phase,
  };
}

class ExternalMarketStore implements MarketStore {
  private readonly quotes = new Map<string, Quote>();
  private readonly bars = new Map<string, LiveBarState>();
  private readonly quoteListeners = new Map<string, Set<() => void>>();
  private readonly barListeners = new Map<string, Set<() => void>>();
  private readonly sessionListeners = new Set<() => void>();
  private sessionState: SessionState = { phase: "CLOSED" };

  seedQuotes(initialQuotes: readonly Quote[]): void {
    for (const quote of initialQuotes) {
      const current = this.quotes.get(quote.sym);
      if (current === undefined || quote.ts >= current.ts) {
        this.setQuote(quote);
      }
    }
  }

  applySnap(channel: string, data: unknown): void {
    if (channel.startsWith(QUOTE_PREFIX) || channel.startsWith(IDX_PREFIX)) {
      const parsed = quoteSchema.safeParse(data);
      if (parsed.success) this.setQuote(parsed.data);
      return;
    }
    if (channel.startsWith(BAR_PREFIX) && channel.endsWith(BAR_SUFFIX)) {
      const parsed = barEventSchema.safeParse(data);
      if (parsed.success) {
        this.setBar(parsed.data.sym, { b: parsed.data.b, closed: parsed.data.closed });
      }
    }
  }

  applyQ(ts: number, rows: readonly QuoteTupleRow[]): void {
    this.sessionState = { ...this.sessionState, lastFrameTs: ts };
    for (const row of rows) {
      const existing = this.quotes.get(row[0]);
      this.setQuote(mergeQuoteRow(existing, row, { ts, phase: this.sessionState.phase }));
    }
  }

  applyBar(channel: string, bar: Bar1m, closed: boolean): void {
    if (!channel.startsWith(BAR_PREFIX) || !channel.endsWith(BAR_SUFFIX)) return;
    const symbol = channel.slice(BAR_PREFIX.length, -BAR_SUFFIX.length);
    this.setBar(symbol, { b: bar, closed });
  }

  applySession(update: Partial<SessionState>): void {
    const nextState: SessionState = { ...this.sessionState, ...update };
    const changed =
      nextState.phase !== this.sessionState.phase ||
      nextState.source !== this.sessionState.source ||
      nextState.delayMs !== this.sessionState.delayMs;
    this.sessionState = nextState;
    if (changed) notifySet(this.sessionListeners);
  }

  getQuote(symbol: string): Quote | undefined {
    return this.quotes.get(symbol);
  }

  getBar(symbol: string): LiveBarState | undefined {
    return this.bars.get(symbol);
  }

  getSession(): SessionState {
    return this.sessionState;
  }

  subscribe(symbol: string, callback: () => void): () => void {
    return addListener(this.quoteListeners, symbol, callback);
  }

  subscribeBar(symbol: string, callback: () => void): () => void {
    return addListener(this.barListeners, symbol, callback);
  }

  subscribeSession(callback: () => void): () => void {
    this.sessionListeners.add(callback);
    return () => {
      this.sessionListeners.delete(callback);
    };
  }

  private setQuote(quote: Quote): void {
    this.quotes.set(quote.sym, quote);
    notifySet(this.quoteListeners.get(quote.sym));
  }

  private setBar(symbol: string, state: LiveBarState): void {
    this.bars.set(symbol, state);
    notifySet(this.barListeners.get(symbol));
  }
}

export function createMarketStore(): MarketStore {
  return new ExternalMarketStore();
}

import {
  barEventSchema,
  quoteWithFreshnessSchema,
  type Bar1m,
  type QuoteWithFreshness,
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
  seedQuotes(quotes: readonly QuoteWithFreshness[]): void;
  applySnap(channel: string, data: unknown): void;
  applyQ(ts: number, rows: readonly QuoteTupleRow[]): void;
  applyBar(channel: string, bar: Bar1m, closed: boolean): void;
  applySession(update: Partial<SessionState>): void;
  getQuote(symbol: string): QuoteWithFreshness | undefined;
  getBar(symbol: string): LiveBarState | undefined;
  /** Final 1m bars seen live, oldest first: frames with `closed:true`, or a bar superseded by a newer bucket. */
  getClosedBars(symbol: string): readonly Bar1m[];
  getSession(): SessionState;
  subscribe(symbol: string, callback: () => void): () => void;
  subscribeBar(symbol: string, callback: () => void): () => void;
  subscribeSession(callback: () => void): () => void;
}

const QUOTE_PREFIX = "q:";
const IDX_PREFIX = "idx:";
const BAR_PREFIX = "bar:";
const BAR_SUFFIX = ":1m";
// One VN trading day (09:00–15:00) of 1m bars plus margin; older bars come from REST /bars.
const MAX_CLOSED_BARS = 400;
const NO_CLOSED_BARS: readonly Bar1m[] = [];

/** Returns a new list with `bar` inserted or replacing the bar of the same bucket, capped and sorted. */
export function upsertClosedBar(bars: readonly Bar1m[], bar: Bar1m): readonly Bar1m[] {
  const last = bars.at(-1);
  if (last === undefined || bar[0] > last[0]) return [...bars, bar].slice(-MAX_CLOSED_BARS);
  const others = bars.filter((existing) => existing[0] !== bar[0]);
  return [...others, bar].toSorted((first, second) => first[0] - second[0]).slice(-MAX_CLOSED_BARS);
}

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
  existing: QuoteWithFreshness | undefined,
  row: QuoteTupleRow,
  context: { readonly ts: number; readonly phase: SessionPhase },
): QuoteWithFreshness {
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
  private readonly quotes = new Map<string, QuoteWithFreshness>();
  private readonly bars = new Map<string, LiveBarState>();
  private readonly closedBars = new Map<string, readonly Bar1m[]>();
  private readonly quoteListeners = new Map<string, Set<() => void>>();
  private readonly barListeners = new Map<string, Set<() => void>>();
  private readonly sessionListeners = new Set<() => void>();
  private sessionState: SessionState = { phase: "CLOSED" };

  seedQuotes(initialQuotes: readonly QuoteWithFreshness[]): void {
    for (const quote of initialQuotes) {
      const current = this.quotes.get(quote.sym);
      if (current === undefined || quote.ts >= current.ts) {
        this.setQuote(quote);
      }
    }
  }

  applySnap(channel: string, data: unknown): void {
    if (channel.startsWith(QUOTE_PREFIX) || channel.startsWith(IDX_PREFIX)) {
      const parsed = quoteWithFreshnessSchema.safeParse(data);
      if (parsed.success) {
        const existing = this.quotes.get(parsed.data.sym);
        const next =
          parsed.data.freshness === undefined && existing?.freshness !== undefined
            ? { ...parsed.data, freshness: existing.freshness }
            : parsed.data;
        this.setQuote(next);
      }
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

  getQuote(symbol: string): QuoteWithFreshness | undefined {
    return this.quotes.get(symbol);
  }

  getBar(symbol: string): LiveBarState | undefined {
    return this.bars.get(symbol);
  }

  getClosedBars(symbol: string): readonly Bar1m[] {
    return this.closedBars.get(symbol) ?? NO_CLOSED_BARS;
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

  private recordClosedBar(symbol: string, bar: Bar1m): void {
    this.closedBars.set(symbol, upsertClosedBar(this.getClosedBars(symbol), bar));
  }

  private setQuote(quote: QuoteWithFreshness): void {
    this.quotes.set(quote.sym, quote);
    notifySet(this.quoteListeners.get(quote.sym));
  }

  private setBar(symbol: string, state: LiveBarState): void {
    const previous = this.bars.get(symbol);
    // A frame for a newer bucket proves the previous bar final even if its closed frame was coalesced away.
    if (previous !== undefined && previous.b[0] < state.b[0]) this.recordClosedBar(symbol, previous.b);
    if (state.closed) this.recordClosedBar(symbol, state.b);
    this.bars.set(symbol, state);
    notifySet(this.barListeners.get(symbol));
  }
}

export function createMarketStore(): MarketStore {
  return new ExternalMarketStore();
}

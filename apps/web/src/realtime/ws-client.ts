import {
  MAX_CHANNELS_PER_CONNECTION,
  serverMessageSchema,
  type ServerMessage,
  type WsErrorCode,
} from "@gemtrade/contracts";

import type { MarketStore } from "./market-store";
import { reconnectDelay } from "./reconnect-delay";

// Coalesce window changes (board scroll) into at most one sub + one unsub per flush.
export const FLUSH_INTERVAL_MS = 200;
const PING_INTERVAL_MS = 25_000;
export const STABLE_CONNECTION_MS = 5000;
const SOCKET_OPEN_STATE = 1;
// Half the server budget (TokenBucket 20/s, burst 20) so pings and bursts never trip `rate_limited`.
const CLIENT_COMMANDS_PER_SECOND = 10;
const CLIENT_COMMAND_BURST = 10;
const MILLISECONDS_PER_SECOND = 1000;
// The server does not say which command it refused, so replay every command sent this recently.
const RETRY_WINDOW_MS = 2000;
const BACKOFF_BASE_MS = 250;
const BACKOFF_MAX_MS = 5000;
const BACKOFF_FACTOR = 2;
// Server slots freed per too_many_channels by unsubscribing the oldest quote channels.
const EVICT_STEP_CHANNELS = 20;
const EVICTABLE_PREFIX = "q:";

export type WsStatus = "connecting" | "open" | "closed";

export interface SocketLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { readonly data: string }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export interface WsClientOptions {
  readonly url: string;
  readonly socketFactory?: (url: string) => SocketLike;
  readonly clock?: () => number;
  readonly random?: () => number;
  readonly store: MarketStore;
}

export interface WsClient {
  readonly status: WsStatus;
  subscribe(channels: readonly string[]): () => void;
  onEvent(kind: string, callback: (id: string, version?: number) => void): () => void;
  onReconnect(callback: () => void): () => void;
  onStatusChange(callback: () => void): () => void;
  reconnect(): void;
  close(): void;
}

function defaultSocketFactory(url: string): SocketLike {
  return new WebSocket(url) as unknown as SocketLike;
}

interface SentCommand {
  readonly op: "sub" | "unsub";
  readonly channels: readonly string[];
  readonly sentAtMs: number;
}

interface FrameHandlers {
  readonly store: MarketStore;
  readonly eventListeners: Map<string, Set<(id: string, version?: number) => void>>;
  readonly onHello: (maxChannels: number) => void;
  readonly onError: (code: WsErrorCode, message: string | undefined) => void;
}

class CommandBucket {
  private tokens = CLIENT_COMMAND_BURST;
  private lastRefillMs: number | null = null;

  take(nowMs: number): boolean {
    if (this.lastRefillMs !== null && nowMs > this.lastRefillMs) {
      const refill = ((nowMs - this.lastRefillMs) / MILLISECONDS_PER_SECOND) * CLIENT_COMMANDS_PER_SECOND;
      this.tokens = Math.min(CLIENT_COMMAND_BURST, this.tokens + refill);
    }
    this.lastRefillMs = nowMs;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

function parseServerFrame(rawData: string): ServerMessage | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawData);
  } catch (error) {
    console.warn("ws: dropped a server frame that is not JSON", error);
    return null;
  }
  const parsed = serverMessageSchema.safeParse(decoded);
  if (!parsed.success) {
    console.warn("ws: dropped a server frame that does not match serverMessageSchema", parsed.error);
    return null;
  }
  return parsed.data;
}

function applySysFrame(store: MarketStore, frame: Extract<ServerMessage, { t: "sys" }>): void {
  store.applySession({
    ...(frame.session ? { phase: frame.session } : {}),
    ...(frame.source_switch ? { source: frame.source_switch.to } : {}),
  });
}

function dispatchServerFrame(rawData: string, handlers: FrameHandlers): void {
  const frame = parseServerFrame(rawData);
  if (frame === null) return;
  const { store } = handlers;
  switch (frame.t) {
    case "hello": {
      store.applySession({ phase: frame.session });
      handlers.onHello(frame.limits.max_ch);
      return;
    }
    case "snap": {
      store.applySnap(frame.ch, frame.d);
      return;
    }
    case "q": {
      store.applyQ(frame.ts, frame.d);
      return;
    }
    case "bar": {
      store.applyBar(frame.ch, frame.b, frame.closed);
      return;
    }
    case "sys": {
      applySysFrame(store, frame);
      return;
    }
    case "evt": {
      for (const listener of handlers.eventListeners.get(frame.kind) ?? []) {
        if (frame.version === undefined) listener(frame.id);
        else listener(frame.id, frame.version);
      }
      return;
    }
    case "err": {
      handlers.onError(frame.code, frame.msg);
      return;
    }
    case "pong": {
      return;
    }
  }
}

/** Channels to hold on the server: everything wanted, minus the oldest board quotes beyond the budget. */
function selectServerChannels(wanted: readonly string[], budget: number): Set<string> {
  const overflow = wanted.length - budget;
  if (overflow <= 0) return new Set(wanted);
  const evicted = new Set(wanted.filter((channel) => channel.startsWith(EVICTABLE_PREFIX)).slice(0, overflow));
  console.warn(`ws: ${wanted.length} channels wanted, budget ${budget}; dropping ${evicted.size} oldest quote channels`);
  return new Set(wanted.filter((channel) => !evicted.has(channel)).slice(0, budget));
}

function chunk(channels: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let start = 0; start < channels.length; start += MAX_CHANNELS_PER_CONNECTION) {
    chunks.push(channels.slice(start, start + MAX_CHANNELS_PER_CONNECTION));
  }
  return chunks;
}

class ManagedWsClient implements WsClient {
  private readonly url: string;
  private readonly socketFactory: (url: string) => SocketLike;
  private readonly clock: () => number;
  private readonly random: () => number;
  private readonly store: MarketStore;

  /**
   * Insertion order = time of the last 0→1 transition. The board releases and re-takes its window on
   * every scroll, so its rows are usually the newest; long-lived quotes elsewhere are the oldest.
   */
  private readonly refCounts = new Map<string, number>();
  /** A superset of what the server holds; diffed against `refCounts` on every flush. */
  private readonly serverChannels = new Set<string>();
  /** In `serverChannels` but possibly not held (a refused or unanswered command): re-sub if wanted, unsub if not. */
  private readonly unconfirmedChannels = new Set<string>();
  /** Wanted channels dropped after too_many_channels; cleared when released or on reconnect. */
  private readonly evictedChannels = new Set<string>();
  private recentCommands: SentCommand[] = [];
  private readonly bucket = new CommandBucket();
  private readonly eventListeners = new Map<string, Set<(id: string, version?: number) => void>>();
  private readonly reconnectListeners = new Set<() => void>();
  private readonly statusListeners = new Set<() => void>();
  private readonly frameHandlers: FrameHandlers;

  private socket: SocketLike | null = null;
  private currentStatus: WsStatus = "connecting";
  private reconnectAttempt = 0;
  private hasConnectedOnce = false;
  private stopped = false;
  private maxChannels = MAX_CHANNELS_PER_CONNECTION;
  private backoffAttempt = 0;
  private backoffUntilMs = 0;
  private batchTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: WsClientOptions) {
    this.url = options.url;
    this.socketFactory = options.socketFactory ?? defaultSocketFactory;
    this.clock = options.clock ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.store = options.store;
    this.frameHandlers = {
      store: this.store,
      eventListeners: this.eventListeners,
      onHello: (maxChannels) => {
        this.maxChannels = maxChannels;
        this.armBackoffReset();
      },
      onError: (code, message) => this.handleServerError(code, message),
    };
    this.connect();
  }

  get status(): WsStatus {
    return this.currentStatus;
  }

  subscribe(channels: readonly string[]): () => void {
    const unique = [...new Set(channels)];
    for (const channel of unique) {
      const current = this.refCounts.get(channel) ?? 0;
      this.refCounts.set(channel, current + 1);
      if (current === 0) this.scheduleBatch(FLUSH_INTERVAL_MS);
    }
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.releaseChannels(unique);
    };
  }

  onEvent(kind: string, callback: (id: string, version?: number) => void): () => void {
    let set = this.eventListeners.get(kind);
    if (!set) {
      set = new Set();
      this.eventListeners.set(kind, set);
    }
    set.add(callback);
    return () => {
      set.delete(callback);
    };
  }

  onReconnect(callback: () => void): () => void {
    this.reconnectListeners.add(callback);
    return () => {
      this.reconnectListeners.delete(callback);
    };
  }

  onStatusChange(callback: () => void): () => void {
    this.statusListeners.add(callback);
    return () => {
      this.statusListeners.delete(callback);
    };
  }

  reconnect(): void {
    if (this.stopped) return;
    this.clearTimers();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const previousSocket = this.socket;
    this.socket = null;
    previousSocket?.close();
    this.connect();
  }

  close(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket?.close();
  }

  private releaseChannels(channels: readonly string[]): void {
    for (const channel of channels) {
      const current = this.refCounts.get(channel) ?? 0;
      if (current <= 1) {
        this.refCounts.delete(channel);
        this.evictedChannels.delete(channel);
        this.scheduleBatch(FLUSH_INTERVAL_MS);
      } else {
        this.refCounts.set(channel, current - 1);
      }
    }
  }

  private setStatus(next: WsStatus): void {
    if (this.currentStatus === next) return;
    this.currentStatus = next;
    for (const listener of this.statusListeners) listener();
  }

  private handleServerError(code: WsErrorCode, message: string | undefined): void {
    if (code === "bad_channel") {
      console.warn("ws: server rejected channels", message);
      return;
    }
    this.markRecentCommandsUnconfirmed();
    if (code === "too_many_channels") {
      console.warn("ws: server channel cap reached; unsubscribing the oldest quote channels", message);
      this.evictOldestQuoteChannels();
    }
    const delayMs = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * BACKOFF_FACTOR ** this.backoffAttempt);
    this.backoffAttempt += 1;
    this.backoffUntilMs = this.clock() + delayMs;
    this.scheduleBatch(delayMs);
  }

  /**
   * The server does not say which command it refused, so every recent channel may or may not be held.
   * Keeping them in `serverChannels` (never forgetting a possibly accepted sub) and flagging them makes
   * the next flush re-send sub or unsub; both are idempotent on the server.
   */
  private markRecentCommandsUnconfirmed(): void {
    const cutoffMs = this.clock() - RETRY_WINDOW_MS;
    for (const command of this.recentCommands) {
      if (command.sentAtMs < cutoffMs) continue;
      for (const channel of command.channels) {
        this.serverChannels.add(channel);
        this.unconfirmedChannels.add(channel);
      }
    }
    this.recentCommands = [];
  }

  /** Frees real server slots: the evicted channels leave the target, so the next flush unsubs them. */
  private evictOldestQuoteChannels(): void {
    const candidates = [...this.refCounts.keys()].filter(
      (channel) => channel.startsWith(EVICTABLE_PREFIX) && !this.evictedChannels.has(channel),
    );
    for (const channel of candidates.slice(0, EVICT_STEP_CHANNELS)) {
      this.evictedChannels.add(channel);
      this.serverChannels.add(channel);
      this.unconfirmedChannels.add(channel);
    }
  }

  private flushBatch(): void {
    this.batchTimer = null;
    if (!this.socket || this.socket.readyState !== SOCKET_OPEN_STATE) return;
    const nowMs = this.clock();
    if (nowMs < this.backoffUntilMs) {
      this.scheduleBatch(this.backoffUntilMs - nowMs);
      return;
    }
    const wanted = [...this.refCounts.keys()].filter((channel) => !this.evictedChannels.has(channel));
    const target = selectServerChannels(wanted, this.maxChannels);
    const toUnsub = [...this.serverChannels].filter((channel) => !target.has(channel));
    const toSub = [...target].filter(
      (channel) => !this.serverChannels.has(channel) || this.unconfirmedChannels.has(channel),
    );
    if (toUnsub.length === 0 && toSub.length === 0) {
      this.backoffAttempt = 0;
      return;
    }
    const commands = [
      ...chunk(toUnsub).map((channels) => ({ op: "unsub" as const, channels })),
      ...chunk(toSub).map((channels) => ({ op: "sub" as const, channels })),
    ];
    for (const command of commands) {
      if (!this.bucket.take(nowMs)) {
        this.scheduleBatch(MILLISECONDS_PER_SECOND / CLIENT_COMMANDS_PER_SECOND);
        return;
      }
      this.sendCommand(command, nowMs);
    }
  }

  private sendCommand(command: { readonly op: "sub" | "unsub"; readonly channels: string[] }, nowMs: number): void {
    this.socket?.send(JSON.stringify({ op: command.op, ch: command.channels }));
    for (const channel of command.channels) {
      this.unconfirmedChannels.delete(channel);
      if (command.op === "sub") this.serverChannels.add(channel);
      else this.serverChannels.delete(channel);
    }
    const cutoffMs = nowMs - RETRY_WINDOW_MS;
    this.recentCommands = [
      ...this.recentCommands.filter((sent) => sent.sentAtMs >= cutoffMs),
      { op: command.op, channels: command.channels, sentAtMs: nowMs },
    ];
  }

  private scheduleBatch(delayMs: number): void {
    if (this.batchTimer !== null) return;
    this.batchTimer = setTimeout(() => this.flushBatch(), delayMs);
  }

  /**
   * The upgrade succeeds even when the server then fails (1011) or refuses (1008), so only a socket
   * that said hello and stayed open for STABLE_CONNECTION_MS earns a fresh backoff.
   */
  private armBackoffReset(): void {
    if (this.stableTimer !== null) clearTimeout(this.stableTimer);
    const helloSocket = this.socket;
    this.stableTimer = setTimeout(() => {
      this.stableTimer = null;
      if (this.socket === helloSocket && helloSocket?.readyState === SOCKET_OPEN_STATE) this.reconnectAttempt = 0;
    }, STABLE_CONNECTION_MS);
  }

  private clearTimers(): void {
    if (this.stableTimer !== null) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.batchTimer !== null) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
  }

  private handleOpen(openedSocket: SocketLike): void {
    if (this.stopped || this.socket !== openedSocket) return;
    const isReconnect = this.hasConnectedOnce;
    this.hasConnectedOnce = true;
    this.serverChannels.clear();
    this.recentCommands = [];
    this.unconfirmedChannels.clear();
    this.evictedChannels.clear();
    this.backoffAttempt = 0;
    this.backoffUntilMs = 0;
    this.setStatus("open");
    this.scheduleBatch(FLUSH_INTERVAL_MS);
    this.pingTimer = setInterval(() => {
      if (this.socket && this.socket.readyState === SOCKET_OPEN_STATE) {
        this.socket.send(JSON.stringify({ op: "ping", t: this.clock() }));
      }
    }, PING_INTERVAL_MS);
    if (isReconnect) {
      for (const listener of this.reconnectListeners) listener();
    }
  }

  private handleClose(closedSocket: SocketLike): void {
    if (this.socket !== closedSocket) return;
    this.clearTimers();
    this.setStatus("closed");
    if (this.stopped) return;
    const delayMs = reconnectDelay(this.reconnectAttempt, this.random);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
  }

  private connect(): void {
    if (this.stopped) return;
    this.setStatus("connecting");
    const nextSocket = this.socketFactory(this.url);
    this.socket = nextSocket;
    nextSocket.onopen = () => this.handleOpen(nextSocket);
    nextSocket.onmessage = (event) => dispatchServerFrame(event.data, this.frameHandlers);
    nextSocket.onclose = () => this.handleClose(nextSocket);
  }
}

export function createWsClient(options: WsClientOptions): WsClient {
  return new ManagedWsClient(options);
}

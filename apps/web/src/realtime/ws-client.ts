import { MAX_CHANNELS_PER_CONNECTION, serverMessageSchema } from "@gemtrade/contracts";

import type { MarketStore } from "./market-store";
import { reconnectDelay } from "./reconnect-delay";

const BATCH_WINDOW_MS = 50;
const PING_INTERVAL_MS = 25_000;
const SOCKET_OPEN_STATE = 1;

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
  onEvent(kind: string, callback: (id: string) => void): () => void;
  onReconnect(callback: () => void): () => void;
  onStatusChange(callback: () => void): () => void;
  reconnect(): void;
  close(): void;
}

function defaultSocketFactory(url: string): SocketLike {
  return new WebSocket(url) as unknown as SocketLike;
}

function sendChunks(
  socket: SocketLike | null,
  op: "sub" | "unsub",
  channels: readonly string[],
): void {
  if (!socket || socket.readyState !== SOCKET_OPEN_STATE || channels.length === 0) return;
  for (let start = 0; start < channels.length; start += MAX_CHANNELS_PER_CONNECTION) {
    const slice = channels.slice(start, start + MAX_CHANNELS_PER_CONNECTION);
    socket.send(JSON.stringify({ op, ch: slice }));
  }
}

function dispatchServerFrame(
  rawData: string,
  store: MarketStore,
  eventListeners: Map<string, Set<(id: string) => void>>,
): void {
  try {
    const parsed = serverMessageSchema.safeParse(JSON.parse(rawData));
    if (!parsed.success) return;
    const frame = parsed.data;
    if (frame.t === "hello") {
      store.applySession({ phase: frame.session });
      return;
    }
    if (frame.t === "snap") {
      store.applySnap(frame.ch, frame.d);
      return;
    }
    if (frame.t === "q") {
      store.applyQ(frame.ts, frame.d);
      return;
    }
    if (frame.t === "bar") {
      store.applyBar(frame.ch, frame.b, frame.closed);
      return;
    }
    if (frame.t === "sys") {
      store.applySession({
        ...(frame.session ? { phase: frame.session } : {}),
        ...(frame.source_switch ? { source: frame.source_switch.to } : {}),
      });
      return;
    }
    if (frame.t === "evt") {
      const listeners = eventListeners.get(frame.kind);
      if (listeners) {
        for (const listener of listeners) listener(frame.id);
      }
    }
  } catch {
    // Ignore malformed server frame.
  }
}

class ManagedWsClient implements WsClient {
  private readonly url: string;
  private readonly socketFactory: (url: string) => SocketLike;
  private readonly clock: () => number;
  private readonly random: () => number;
  private readonly store: MarketStore;

  private readonly refCounts = new Map<string, number>();
  private readonly pendingSubs = new Set<string>();
  private readonly pendingUnsubs = new Set<string>();
  private readonly eventListeners = new Map<string, Set<(id: string) => void>>();
  private readonly reconnectListeners = new Set<() => void>();
  private readonly statusListeners = new Set<() => void>();

  private socket: SocketLike | null = null;
  private currentStatus: WsStatus = "connecting";
  private reconnectAttempt = 0;
  private hasConnectedOnce = false;
  private stopped = false;
  private batchTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: WsClientOptions) {
    this.url = options.url;
    this.socketFactory = options.socketFactory ?? defaultSocketFactory;
    this.clock = options.clock ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.store = options.store;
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
      if (current === 0) {
        this.pendingUnsubs.delete(channel);
        this.pendingSubs.add(channel);
        this.scheduleBatch();
      }
    }
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.releaseChannels(unique);
    };
  }

  onEvent(kind: string, callback: (id: string) => void): () => void {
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
        this.pendingSubs.delete(channel);
        this.pendingUnsubs.add(channel);
        this.scheduleBatch();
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

  private flushBatch(): void {
    this.batchTimer = null;
    if (!this.socket || this.socket.readyState !== SOCKET_OPEN_STATE) return;
    const toSub = [...this.pendingSubs].filter((ch) => (this.refCounts.get(ch) ?? 0) > 0);
    const toUnsub = [...this.pendingUnsubs].filter((ch) => (this.refCounts.get(ch) ?? 0) === 0);
    this.pendingSubs.clear();
    this.pendingUnsubs.clear();
    sendChunks(this.socket, "sub", toSub);
    sendChunks(this.socket, "unsub", toUnsub);
  }

  private scheduleBatch(): void {
    if (this.batchTimer !== null) return;
    this.batchTimer = setTimeout(() => this.flushBatch(), BATCH_WINDOW_MS);
  }

  private clearTimers(): void {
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
    this.reconnectAttempt = 0;
    this.setStatus("open");
    for (const channel of this.refCounts.keys()) {
      this.pendingSubs.add(channel);
    }
    this.pendingUnsubs.clear();
    this.scheduleBatch();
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
    nextSocket.onmessage = (event) =>
      dispatchServerFrame(event.data, this.store, this.eventListeners);
    nextSocket.onclose = () => this.handleClose(nextSocket);
  }
}

export function createWsClient(options: WsClientOptions): WsClient {
  return new ManagedWsClient(options);
}

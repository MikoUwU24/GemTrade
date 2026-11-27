import { randomUUID } from "node:crypto";

import {
  barEventSchema,
  clientMessageSchema,
  MAX_CHANNELS_PER_CONNECTION,
  quoteSchema,
  sysMessageSchema,
  userEventSchema,
  type Channel,
  type ServerMessage,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import type { RawData, WebSocket } from "ws";

import { resolveSession } from "../auth/session.js";
import { clientIpOf } from "../client-ip.js";
import type { TrustProxySetting } from "../config.js";
import { readSysState } from "../market/quotes.js";
import { BACKPRESSURE_CLOSE_CODE, backpressureAction } from "./core/backpressure.js";
import { ConnectionRegistry } from "./core/connection-registry.js";
import { FrameBatcher } from "./core/frame-batcher.js";
import { isIdle } from "./core/heartbeat.js";
import { TokenBucket } from "./core/rate-limiter.js";
import { ClientSubscriptions } from "./core/subscriptions.js";
import { MarketSubscriber, type ChannelListener } from "./market-subscriber.js";
import { loadChannelSnapshots } from "./snapshots.js";

const DEFAULT_TICK_INTERVAL_MS = 250;
const SESSION_RECHECK_INTERVAL_MS = 300_000;
const POLICY_VIOLATION_CLOSE_CODE = 1008;
const IDLE_CLOSE_CODE = 1000;
const OPEN_READY_STATE = 1;
const TERMINATE_GRACE_MS = 1000;

export interface GatewayOptions {
  readonly tickIntervalMs?: number;
  readonly bufferedAmountOf?: (sid: string, socket: WebSocket) => number;
}

export interface GatewayDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly subscriber: Redis;
  readonly clock: () => Date;
  readonly appOrigin: string;
  readonly trustProxy: TrustProxySetting;
  readonly options?: GatewayOptions;
}

function sendFrame(socket: WebSocket, frame: ServerMessage): void {
  if (socket.readyState !== OPEN_READY_STATE) return;
  socket.send(JSON.stringify(frame));
}

function parseSysFrame(rawPayload: string): ServerMessage | null {
  try {
    const parsed = sysMessageSchema.safeParse(JSON.parse(rawPayload));
    if (!parsed.success) return null;
    if (parsed.data.kind === "session") {
      return { t: "sys", session: parsed.data.phase };
    }
    if (parsed.data.kind === "source_switch") {
      return {
        t: "sys",
        source_switch: { from: parsed.data.from, to: parsed.data.to },
      };
    }
    return null;
  } catch {
    return null;
  }
}

function isRawSubOrUnsub(
  decoded: unknown,
): decoded is { readonly op: "sub" | "unsub"; readonly ch: string[] } {
  if (typeof decoded !== "object" || decoded === null) return false;
  const candidate = decoded as { op?: unknown; ch?: unknown };
  if (candidate.op !== "sub" && candidate.op !== "unsub") return false;
  return Array.isArray(candidate.ch) && candidate.ch.every((item) => typeof item === "string");
}

interface ClientSessionConfig {
  readonly sid: string;
  readonly socket: WebSocket;
  readonly connectionKey: string;
  readonly cookieHeader: string | undefined;
  readonly verifiedUserId: string | null;
  readonly deps: GatewayDeps;
  readonly marketSub: MarketSubscriber;
}

class GatewayClientSession {
  readonly sid: string;
  readonly socket: WebSocket;
  readonly connectionKey: string;
  private readonly cookieHeader: string | undefined;
  private readonly subs: ClientSubscriptions;
  private readonly rateLimiter = new TokenBucket();
  private readonly batcher = new FrameBatcher();
  private readonly deps: GatewayDeps;
  private readonly marketSub: MarketSubscriber;
  private readonly onValkeyMessage: ChannelListener;
  private lastSeenMs: number;
  private lastAuthCheckMs: number;
  private overFourMbSinceMs: number | null = null;
  private payloadQueue: Promise<void> = Promise.resolve();
  private onCleanup: (() => void) | null = null;
  closed = false;

  constructor(config: ClientSessionConfig) {
    this.sid = config.sid;
    this.socket = config.socket;
    this.connectionKey = config.connectionKey;
    this.cookieHeader = config.cookieHeader;
    this.subs = new ClientSubscriptions({ userId: config.verifiedUserId });
    this.deps = config.deps;
    this.marketSub = config.marketSub;
    const nowMs = config.deps.clock().getTime();
    this.lastSeenMs = nowMs;
    this.lastAuthCheckMs = nowMs;
    this.onValkeyMessage = (channel, rawPayload) => this.routeValkeyPayload(channel, rawPayload);
  }

  setCleanupHandler(handler: () => void): void {
    this.onCleanup = handler;
  }

  unsubscribeAll(): void {
    const active = this.subs.list();
    if (active.length === 0) return;
    this.subs.remove(active);
    for (const channel of active) {
      void this.marketSub.unsubscribe(channel, this.onValkeyMessage);
    }
  }

  beginClose(code: number, reason: string): void {
    this.onCleanup?.();
    this.socket.close(code, reason);
    const killTimer = setTimeout(() => {
      if (this.socket.readyState === OPEN_READY_STATE) {
        this.socket.terminate();
      }
    }, TERMINATE_GRACE_MS);
    killTimer.unref();
  }

  tick(): void {
    if (this.closed) return;
    const nowMs = this.deps.clock().getTime();
    if (isIdle(this.lastSeenMs, nowMs)) {
      this.beginClose(IDLE_CLOSE_CODE, "Idle timeout");
      return;
    }
    void this.recheckAuthIfDue().catch(() => undefined);
    const bufferedBytes =
      this.deps.options?.bufferedAmountOf?.(this.sid, this.socket) ?? this.socket.bufferedAmount;
    const decision = backpressureAction(bufferedBytes, this.overFourMbSinceMs, nowMs);
    this.overFourMbSinceMs = decision.overFourMbSinceMs;
    if (decision.action === "close-4008") {
      this.beginClose(BACKPRESSURE_CLOSE_CODE, "Backpressure limit exceeded");
      return;
    }
    if (decision.action === "skip-market") return;
    for (const frame of this.batcher.drain(nowMs)) {
      sendFrame(this.socket, frame);
    }
  }

  enqueuePayload(rawData: RawData): Promise<void> {
    this.payloadQueue = this.payloadQueue
      .then(() => this.handlePayload(rawData))
      .catch(() => undefined);
    return this.payloadQueue;
  }

  async handlePayload(rawData: RawData): Promise<void> {
    if (this.closed) return;
    const nowMs = this.deps.clock().getTime();
    this.lastSeenMs = nowMs;
    let decoded: unknown;
    try {
      decoded = JSON.parse(String(rawData));
    } catch {
      sendFrame(this.socket, { t: "err", code: "bad_channel", msg: "Malformed JSON" });
      return;
    }
    if (isRawSubOrUnsub(decoded)) {
      if (!this.rateLimiter.take(nowMs)) {
        sendFrame(this.socket, { t: "err", code: "rate_limited" });
        return;
      }
      if (decoded.op === "sub") {
        await this.handleSub(decoded.ch);
        return;
      }
      await this.handleUnsub(decoded.ch);
      return;
    }
    const parsed = clientMessageSchema.safeParse(decoded);
    if (!parsed.success) {
      sendFrame(this.socket, { t: "err", code: "bad_channel" });
      return;
    }
    if (parsed.data.op === "ping") {
      await this.recheckAuthIfDue();
      sendFrame(this.socket, { t: "pong", ts: nowMs });
    }
  }

  private routeValkeyPayload(channel: string, rawPayload: string): void {
    if (!this.subs.has(channel)) return;
    try {
      const parsed: unknown = JSON.parse(rawPayload);
      if (channel.startsWith("q:") || channel.startsWith("idx:")) {
        const quote = quoteSchema.safeParse(parsed);
        if (quote.success) {
          this.batcher.pushQuote(quote.data);
          return;
        }
      }
      if (channel.startsWith("bar:")) {
        const bar = barEventSchema.safeParse(parsed);
        if (bar.success) {
          this.batcher.pushBar(channel, bar.data);
          return;
        }
      }
      if (channel.startsWith("user:")) {
        const event = userEventSchema.safeParse(parsed);
        if (event.success) {
          sendFrame(this.socket, { t: "evt", kind: event.data.evt, id: event.data.id });
          return;
        }
      }
    } catch {
      // Ignore malformed messages on Valkey pub/sub.
    }
  }

  private async refreshAuth(): Promise<void> {
    const now = this.deps.clock();
    this.lastAuthCheckMs = now.getTime();
    if (this.cookieHeader === undefined) return;
    const auth = await resolveSession(this.deps.db, this.cookieHeader, now);
    const nextUserId = auth?.emailVerified ? auth.userId : null;
    const dropped = this.subs.setUserId(nextUserId);
    for (const channel of dropped) {
      await this.marketSub.unsubscribe(channel, this.onValkeyMessage);
    }
  }

  private async recheckAuthIfDue(): Promise<void> {
    const nowMs = this.deps.clock().getTime();
    if (nowMs - this.lastAuthCheckMs < SESSION_RECHECK_INTERVAL_MS) return;
    await this.refreshAuth();
  }

  private async handleSub(requested: readonly Channel[]): Promise<void> {
    if (requested.some((channel) => channel.startsWith("user:"))) {
      await this.refreshAuth();
    } else {
      await this.recheckAuthIfDue();
    }
    if (this.closed) return;
    const { added, rejected } = this.subs.add(requested);
    for (const item of rejected) {
      sendFrame(this.socket, { t: "err", code: item.code, msg: item.channel });
    }
    for (const channel of added) {
      if (this.closed) {
        this.unsubscribeAll();
        return;
      }
      await this.marketSub.subscribe(channel, this.onValkeyMessage);
    }
    if (this.closed) {
      this.unsubscribeAll();
      return;
    }
    const snapshots = await loadChannelSnapshots(this.deps.redis, added);
    if (this.closed) return;
    for (const snap of snapshots) {
      sendFrame(this.socket, snap);
    }
  }

  private async handleUnsub(requested: readonly Channel[]): Promise<void> {
    const removed = this.subs.remove(requested);
    for (const channel of removed) {
      await this.marketSub.unsubscribe(channel, this.onValkeyMessage);
    }
  }
}

interface GatewayRuntime {
  readonly deps: GatewayDeps;
  readonly registry: ConnectionRegistry;
  readonly marketSub: MarketSubscriber;
  readonly clients: Set<GatewayClientSession>;
}

function bindSocketLifecycle(
  socket: WebSocket,
  session: GatewayClientSession,
  runtime: GatewayRuntime,
): { enqueueOrDispatch: (data: RawData) => void; markReady: () => Promise<void> } {
  const { registry, clients } = runtime;
  const pendingMessages: RawData[] = [];
  let ready = false;

  const cleanup = () => {
    if (session.closed) return;
    // eslint-disable-next-line no-param-reassign -- session lifecycle state owned by this socket handler
    session.closed = true;
    clients.delete(session);
    registry.close(session.connectionKey);
    session.unsubscribeAll();
  };

  socket.on("close", cleanup);
  socket.on("error", cleanup);
  session.setCleanupHandler(cleanup);

  return {
    enqueueOrDispatch(data: RawData) {
      if (!ready) {
        pendingMessages.push(data);
        return;
      }
      void session.enqueuePayload(data);
    },
    async markReady() {
      ready = true;
      for (const queued of pendingMessages.splice(0)) {
        if (session.closed) break;
        await session.enqueuePayload(queued);
      }
    },
  };
}

async function handleConnection(
  socket: WebSocket,
  request: FastifyRequest,
  runtime: GatewayRuntime,
): Promise<void> {
  const { deps, registry, marketSub, clients } = runtime;
  const origin = request.headers.origin;
  if (origin !== undefined && origin !== deps.appOrigin) {
    request.log.warn({ origin, appOrigin: deps.appOrigin }, "ws origin mismatch");
    socket.close(POLICY_VIOLATION_CLOSE_CODE, "Origin mismatch");
    return;
  }
  const resolvedAuth =
    request.auth !== undefined
      ? request.auth
      : await resolveSession(deps.db, request.headers.cookie, deps.clock());
  const verifiedUserId = resolvedAuth?.emailVerified ? resolvedAuth.userId : null;
  const connectionKey = verifiedUserId !== null ? `user:${verifiedUserId}` : `ip:${clientIpOf(request, deps.trustProxy)}`;
  if (!registry.tryOpen(connectionKey)) {
    socket.close(POLICY_VIOLATION_CLOSE_CODE, "Too many connections");
    return;
  }

  const sid = randomUUID();
  const session = new GatewayClientSession({
    sid,
    socket,
    connectionKey,
    cookieHeader: request.headers.cookie,
    verifiedUserId,
    deps,
    marketSub,
  });
  clients.add(session);
  const lifecycle = bindSocketLifecycle(socket, session, runtime);
  socket.on("message", lifecycle.enqueueOrDispatch);

  const { phase } = await readSysState(deps.redis);
  if (session.closed) return;
  sendFrame(socket, {
    t: "hello",
    sid,
    server_ts: deps.clock().getTime(),
    session: phase,
    limits: { max_ch: MAX_CHANNELS_PER_CONNECTION },
  });
  await lifecycle.markReady();
}

export async function registerGateway(app: FastifyInstance, deps: GatewayDeps): Promise<void> {
  const registry = new ConnectionRegistry();
  const marketSub = new MarketSubscriber(deps.subscriber);
  const clients = new Set<GatewayClientSession>();

  await marketSub.start((_channel, rawPayload) => {
    const sysFrame = parseSysFrame(rawPayload);
    if (sysFrame === null) return;
    for (const client of clients) {
      sendFrame(client.socket, sysFrame);
    }
  });

  const tickIntervalMs = deps.options?.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
  const timer = setInterval(() => {
    for (const client of clients) {
      client.tick();
    }
  }, tickIntervalMs);
  timer.unref();

  app.addHook("onClose", async () => {
    clearInterval(timer);
    for (const client of clients) {
      client.socket.terminate();
    }
    clients.clear();
  });

  const runtime: GatewayRuntime = { deps, registry, marketSub, clients };
  app.get("/ws", { websocket: true }, async (socket: WebSocket, request: FastifyRequest) => {
    await handleConnection(socket, request, runtime);
  });
}

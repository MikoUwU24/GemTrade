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
  type WsErrorCode,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import type { RawData, WebSocket } from "ws";

import { readSessionToken, resolveSession } from "../auth/session.js";
import type { ClientIpResolver } from "../client-ip.js";
import { ProblemError } from "../problem.js";
import { BOARD_SESSION_MARKET, readSysState } from "../market/quotes.js";
import type { WsMetricsHooks } from "../metrics/registry.js";
import { BACKPRESSURE_CLOSE_CODE, backpressureAction } from "./core/backpressure.js";
import { ConnectionRegistry } from "./core/connection-registry.js";
import { FrameBatcher } from "./core/frame-batcher.js";
import { isIdle } from "./core/heartbeat.js";
import { TokenBucket } from "./core/rate-limiter.js";
import { ClientSubscriptions, type RejectedChannel } from "./core/subscriptions.js";
import { MarketSubscriber, type ChannelListener, type SubscriberConnection } from "./market-subscriber.js";
import { isWsOriginAllowed } from "./origin-check.js";
import { loadChannelSnapshots } from "./snapshots.js";

const DEFAULT_TICK_INTERVAL_MS = 250;
const SESSION_RECHECK_INTERVAL_MS = 300_000;
const POLICY_VIOLATION_CLOSE_CODE = 1008;
const HTTP_FORBIDDEN = 403;
const IDLE_CLOSE_CODE = 1000;
const INTERNAL_ERROR_CLOSE_CODE = 1011;
const OPEN_READY_STATE = 1;
const CLOSED_READY_STATE = 3;
const TERMINATE_GRACE_MS = 1000;

export interface GatewayOptions {
  readonly tickIntervalMs?: number;
  readonly bufferedAmountOf?: (sid: string, socket: WebSocket) => number;
}

export interface GatewayDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly subscriber: SubscriberConnection;
  readonly clock: () => Date;
  readonly appOrigin: string;
  readonly clientIp: ClientIpResolver;
  readonly allowMissingOrigin: boolean;
  readonly options?: GatewayOptions;
  readonly metrics?: WsMetricsHooks;
}

function sendFrame(socket: WebSocket, frame: ServerMessage, metrics?: WsMetricsHooks): void {
  if (socket.readyState !== OPEN_READY_STATE) return;
  socket.send(JSON.stringify(frame));
  metrics?.onFrameSent();
}

function parseSysFrame(rawPayload: string, log: FastifyBaseLogger): ServerMessage | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawPayload);
  } catch (error) {
    log.warn({ err: error }, "ws: dropped a sys:session message that is not JSON");
    return null;
  }
  const parsed = sysMessageSchema.safeParse(decoded);
  if (!parsed.success) {
    log.warn({ issues: parsed.error.issues }, "ws: dropped a sys:session message that fails sysMessageSchema");
    return null;
  }
  if (parsed.data.kind === "session") {
    if (parsed.data.market !== BOARD_SESSION_MARKET) return null;
    return { t: "sys", session: parsed.data.phase };
  }
  if (parsed.data.kind === "source_switch") {
    return { t: "sys", source_switch: { from: parsed.data.from, to: parsed.data.to } };
  }
  return null;
}

const ERR_SAMPLE_SIZE = 5;
// Error replies are best-effort: never queue them onto a client that is not draining its socket.
const ERR_BUFFER_LIMIT_BYTES = 262_144;

function isOversizedChannelList(decoded: unknown): boolean {
  if (typeof decoded !== "object" || decoded === null) return false;
  const channels = (decoded as { ch?: unknown }).ch;
  return Array.isArray(channels) && channels.length > MAX_CHANNELS_PER_CONNECTION;
}

/** One reply per command; channel names are schema-validated (bounded) before they are echoed. */
function summarizeRejected(rejected: readonly RejectedChannel[]): { code: WsErrorCode; msg: string } {
  const code = rejected.some((item) => item.code === "too_many_channels") ? "too_many_channels" : "bad_channel";
  const sample = rejected.slice(0, ERR_SAMPLE_SIZE).map((item) => item.channel);
  const more = rejected.length > ERR_SAMPLE_SIZE ? ",…" : "";
  return { code, msg: `${rejected.length} rejected: ${sample.join(",")}${more}` };
}

interface ClientSessionConfig {
  readonly sid: string;
  readonly socket: WebSocket;
  readonly connectionKey: string;
  readonly cookieHeader: string | undefined;
  readonly verifiedUserId: string | null;
  readonly deps: GatewayDeps;
  readonly marketSub: MarketSubscriber;
  readonly log: FastifyBaseLogger;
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
  private readonly log: FastifyBaseLogger;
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
    this.log = config.log;
    const nowMs = config.deps.clock().getTime();
    this.lastSeenMs = nowMs;
    this.lastAuthCheckMs = nowMs;
    this.onValkeyMessage = (channel, rawPayload) => this.routeValkeyPayload(channel, rawPayload);
  }

  setCleanupHandler(handler: () => void): void {
    this.onCleanup = handler;
  }

  private send(frame: ServerMessage): void {
    sendFrame(this.socket, frame, this.deps.metrics);
  }

  private sendError(code: WsErrorCode, message?: string): void {
    if (this.socket.bufferedAmount > ERR_BUFFER_LIMIT_BYTES) return;
    this.send(message === undefined ? { t: "err", code } : { t: "err", code, msg: message });
  }

  unsubscribeAll(): void {
    const active = this.subs.list();
    if (active.length === 0) return;
    this.subs.remove(active);
    for (const channel of active) {
      // fire-and-forget: the client is gone; a failed UNSUBSCRIBE only leaves an idle Valkey channel.
      this.marketSub.unsubscribe(channel, this.onValkeyMessage).catch((error: unknown) => {
        this.log.warn({ err: error, channel }, "ws: Valkey unsubscribe failed during cleanup");
      });
    }
  }

  beginClose(code: number, reason: string): void {
    this.onCleanup?.();
    this.socket.close(code, reason);
    const killTimer = setTimeout(() => {
      // close() moves the socket to CLOSING, so anything short of CLOSED is a stalled handshake.
      if (this.socket.readyState !== CLOSED_READY_STATE) {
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
    // fire-and-forget: a failed recheck keeps the current auth and retries after the next interval.
    this.recheckAuthIfDue().catch((error: unknown) => {
      this.log.error({ err: error, sid: this.sid }, "ws: session recheck failed");
    });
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
      this.send(frame);
    }
  }

  /** Per-connection boundary: an unexpected DB/Valkey failure closes this socket; the client resubscribes. */
  enqueuePayload(rawData: RawData): Promise<void> {
    this.payloadQueue = this.payloadQueue
      .then(() => this.handlePayload(rawData))
      .catch((error: unknown) => this.failConnection(error, "command failed"));
    return this.payloadQueue;
  }

  failConnection(error: unknown, context: string): void {
    this.log.error({ err: error, sid: this.sid }, `ws: ${context}; closing with 1011`);
    if (this.closed) return;
    this.beginClose(INTERNAL_ERROR_CLOSE_CODE, "Internal error");
  }

  async handlePayload(rawData: RawData): Promise<void> {
    if (this.closed) return;
    const nowMs = this.deps.clock().getTime();
    this.lastSeenMs = nowMs;
    if (!this.rateLimiter.take(nowMs)) {
      this.sendError("rate_limited");
      return;
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(String(rawData));
    } catch {
      this.sendError("bad_channel", "Malformed JSON");
      return;
    }
    const parsed = clientMessageSchema.safeParse(decoded);
    if (!parsed.success) {
      if (isOversizedChannelList(decoded)) {
        this.sendError("too_many_channels", `At most ${MAX_CHANNELS_PER_CONNECTION} channels per command`);
        return;
      }
      this.sendError("bad_channel", "Invalid command");
      return;
    }
    const command = parsed.data;
    if (command.op === "sub") {
      await this.handleSub(command.ch);
      return;
    }
    if (command.op === "unsub") {
      await this.handleUnsub(command.ch);
      return;
    }
    await this.recheckAuthIfDue();
    this.send({ t: "pong", ts: nowMs });
  }

  private routeValkeyPayload(channel: string, rawPayload: string): void {
    if (!this.subs.has(channel)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawPayload);
    } catch (error) {
      this.log.warn({ err: error, channel }, "ws: dropped a Valkey message that is not JSON");
      return;
    }
    if (channel.startsWith("q:") || channel.startsWith("idx:")) {
      const quote = quoteSchema.safeParse(parsed);
      if (quote.success) this.batcher.pushQuote(quote.data);
      return;
    }
    if (channel.startsWith("bar:")) {
      const bar = barEventSchema.safeParse(parsed);
      if (bar.success) this.batcher.pushBar(channel, bar.data);
      return;
    }
    if (channel.startsWith("user:")) {
      const event = userEventSchema.safeParse(parsed);
      if (event.success) {
        const { data } = event;
        this.send({
          t: "evt", kind: data.evt, id: data.id,
          ...(data.evt === "chart_layout_changed" ? { version: data.version } : {}),
        });
      }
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
    if (rejected.length > 0) {
      const summary = summarizeRejected(rejected);
      this.sendError(summary.code, summary.msg);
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
    const snapshots = await loadChannelSnapshots(this.deps.redis, added, this.log);
    if (this.closed) return;
    for (const snap of snapshots) {
      this.send(snap);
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
  const { registry, clients, deps } = runtime;
  const pendingMessages: RawData[] = [];
  let ready = false;

  const cleanup = () => {
    if (session.closed) return;
    // eslint-disable-next-line no-param-reassign -- session lifecycle state owned by this socket handler
    session.closed = true;
    clients.delete(session);
    registry.close(session.connectionKey);
    session.unsubscribeAll();
    deps.metrics?.onDisconnect();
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
      // Chain every queued message before accepting new ones so arrival order is preserved.
      let drained = Promise.resolve();
      for (const queued of pendingMessages.splice(0)) {
        drained = session.enqueuePayload(queued);
      }
      ready = true;
      await drained;
    },
  };
}

async function handleConnection(
  socket: WebSocket,
  request: FastifyRequest,
  runtime: GatewayRuntime,
): Promise<void> {
  const { deps, registry, marketSub, clients } = runtime;
  const verifiedUserId = request.auth?.emailVerified ? request.auth.userId : null;
  const connectionKey = verifiedUserId !== null ? `user:${verifiedUserId}` : `ip:${deps.clientIp(request)}`;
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
    log: request.log,
  });
  clients.add(session);
  const lifecycle = bindSocketLifecycle(socket, session, runtime);
  deps.metrics?.onConnect();
  socket.on("message", lifecycle.enqueueOrDispatch);

  try {
    const { phase } = await readSysState(deps.redis, request.log);
    if (session.closed) return;
    sendFrame(
      socket,
      {
        t: "hello",
        sid,
        server_ts: deps.clock().getTime(),
        session: phase,
        limits: { max_ch: MAX_CHANNELS_PER_CONNECTION },
      },
      deps.metrics,
    );
  } catch (error) {
    session.failConnection(error, "hello failed (sys:state read)");
    return;
  }
  await lifecycle.markReady();
}

export async function registerGateway(app: FastifyInstance, deps: GatewayDeps): Promise<void> {
  const registry = new ConnectionRegistry();
  const marketSub = new MarketSubscriber(deps.subscriber);
  const clients = new Set<GatewayClientSession>();

  await marketSub.start((_channel, rawPayload) => {
    const sysFrame = parseSysFrame(rawPayload, app.log);
    if (sysFrame === null) return;
    for (const client of clients) {
      sendFrame(client.socket, sysFrame, deps.metrics);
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
  const rejectForeignOrigin = async (request: FastifyRequest): Promise<void> => {
    const headers = {
      origin: request.headers.origin,
      hasSessionCookie: readSessionToken(request.headers.cookie) !== undefined,
    };
    if (isWsOriginAllowed(headers, deps)) return;
    request.log.warn({ origin: headers.origin, appOrigin: deps.appOrigin }, "ws upgrade refused: origin");
    throw new ProblemError(
      HTTP_FORBIDDEN,
      "ORIGIN_MISMATCH",
      `WebSocket upgrades must send Origin ${deps.appOrigin}; connect from the GemTrade web app.`,
    );
  };
  app.get(
    "/ws",
    { websocket: true, preValidation: rejectForeignOrigin },
    async (socket: WebSocket, request: FastifyRequest) => {
      await handleConnection(socket, request, runtime);
    },
  );
}

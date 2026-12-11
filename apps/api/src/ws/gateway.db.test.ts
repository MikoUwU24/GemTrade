import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import { buildApp } from "../app.js";
import { FakeClock, FakeMailer } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";
import type { SubscriberConnection } from "./market-subscriber.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://localhost:5173";
const EMAIL_DOMAIN = "@ws-test.example";
const ONE_SECOND_MS = 1000;
const THIRTY_SECONDS_MS = 30_000;
const SIXTY_SECONDS_MS = 60_000;
const TEN_SECONDS_MS = 10_000;
const RECHECK_STEPS = 10;
const FOUR_POINT_ONE_MB = 4_299_161;
const QUOTE_COUNT = 5;
const BASE_PX = 125_000;
const BAND_OFFSET = 8000;
const PRICE_STEP = 100;
const PRICE_BUMP = 500;
const QUOTE_CHG_PCT = 0.5;
const QUOTE_VOL = 1000;
const MESSAGE_WAIT_MS = 1500;
const SHORT_WAIT_MS = 150;
const POLL_INTERVAL_MS = 25;
const BACKPRESSURE_CLOSE_CODE = 4008;
const POLICY_VIOLATION_CLOSE_CODE = 1008;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let subscriber: Redis;
let app: FastifyInstance;
let clock: FakeClock;
let wsUrl: string;
const openClients: WebSocket[] = [];
const simulatedBuffers = new Map<string, number>();

function makeQuoteJson(sym: string, px: number) {
  return JSON.stringify({
    v: 1,
    sym,
    ts: clock.now().getTime(),
    px,
    ref: BASE_PX,
    ceil: BASE_PX + BAND_OFFSET,
    floor: BASE_PX - BAND_OFFSET,
    open: BASE_PX,
    high: px,
    low: BASE_PX,
    chg: px - BASE_PX,
    chgPct: QUOTE_CHG_PCT,
    vol: QUOTE_VOL,
    bid: [],
    ask: [],
    session: "CONT",
  });
}

async function createVerifiedUser(name: string): Promise<{ cookie: string; userId: string; sessionId: string }> {
  const user = await db
    .insertInto("users")
    .values({
      email: `${name}${EMAIL_DOMAIN}`,
      password_hash: "unused",
      nickname: name,
      terms_accepted_at: clock.now(),
      email_verified_at: clock.now(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const token = `${name}-ws-token`;
  const session = await db
    .insertInto("sessions")
    .values({
      user_id: user.id,
      token_hash: hashToken(token),
      last_seen_at: clock.now(),
      created_at: clock.now(),
      ip: "127.0.0.1",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { cookie: `gt_session=${token}`, userId: user.id, sessionId: session.id };
}

type FramePredicate = (message: Record<string, unknown>) => boolean;

interface TestClient {
  readonly socket: WebSocket;
  readonly messages: Array<Record<string, unknown>>;
  nextMessage(label: string, predicate?: FramePredicate, timeoutMs?: number): Promise<Record<string, unknown>>;
  waitForClose(timeoutMs?: number): Promise<{ code: number }>;
  send(payload: unknown): void;
  sendRaw(raw: string): void;
}

function attachClientReader(socket: WebSocket) {
  const messages: Array<Record<string, unknown>> = [];
  const waiters: Array<{
    predicate: FramePredicate;
    resolve: (message: Record<string, unknown>) => void;
  }> = [];

  socket.on("message", (data) => {
    const parsed = JSON.parse(String(data)) as Record<string, unknown>;
    const waiterIndex = waiters.findIndex((waiter) => waiter.predicate(parsed));
    if (waiterIndex !== -1) {
      const [waiter] = waiters.splice(waiterIndex, 1);
      waiter?.resolve(parsed);
      return;
    }
    messages.push(parsed);
  });

  function nextMessage(
    label = "frame",
    predicate: FramePredicate = () => true,
    timeoutMs = MESSAGE_WAIT_MS,
  ): Promise<Record<string, unknown>> {
    const bufferedIndex = messages.findIndex(predicate);
    if (bufferedIndex !== -1) {
      const [found] = messages.splice(bufferedIndex, 1);
      if (found !== undefined) return Promise.resolve(found);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for ${label}; received: ${JSON.stringify(messages)}`)),
        timeoutMs,
      );
      waiters.push({
        predicate,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      });
    });
  }

  return { messages, nextMessage };
}

interface ConnectOptions {
  readonly cookie?: string;
  /** `null` sends no Origin header at all. */
  readonly origin?: string | null;
  readonly clientIp?: string;
}

async function connectClient(options: ConnectOptions = {}): Promise<TestClient> {
  const headers: Record<string, string> = {};
  if (options.origin !== null) headers["origin"] = options.origin ?? APP_ORIGIN;
  if (options.cookie !== undefined) headers["cookie"] = options.cookie;
  if (options.clientIp !== undefined) headers["cf-connecting-ip"] = options.clientIp;
  const socket = new WebSocket(wsUrl, { headers });
  openClients.push(socket);
  const { messages, nextMessage } = attachClientReader(socket);

  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });

  return {
    socket,
    messages,
    nextMessage,
    waitForClose(timeoutMs = MESSAGE_WAIT_MS) {
      if (socket.readyState === WebSocket.CLOSED) return Promise.resolve({ code: 1000 });
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for WS close")), timeoutMs);
        socket.once("close", (code) => {
          clearTimeout(timer);
          resolve({ code });
        });
      });
    },
    send(payload: unknown) {
      socket.send(JSON.stringify(payload));
    },
    sendRaw(raw: string) {
      socket.send(raw);
    },
  };
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${TEST_VALKEY_DB}`);
  }
});

interface StartOptions {
  readonly trustProxy?: string;
  readonly wsAllowMissingOrigin?: boolean;
  readonly wrapSubscriber?: (real: Redis) => SubscriberConnection;
}

async function startApp({ wrapSubscriber, ...appOptions }: StartOptions = {}): Promise<void> {
  subscriber = new Redis(TEST_VALKEY_URL);
  app = buildApp(
    {
      db,
      redis,
      subscriber: wrapSubscriber ? wrapSubscriber(subscriber) : subscriber,
      mailer: new FakeMailer(),
      clock: clock.now,
      appOrigin: APP_ORIGIN,
      wsOptions: {
        tickIntervalMs: 50,
        bufferedAmountOf: (sid, socket) => simulatedBuffers.get(sid) ?? socket.bufferedAmount,
      },
    },
    { logger: false, ...appOptions },
  );
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  wsUrl = `${address.replace("http://", "ws://")}/ws?v=1`;
}

async function stopApp(): Promise<void> {
  for (const client of openClients.splice(0)) {
    if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
      client.terminate();
    }
  }
  await app.close();
  subscriber.disconnect();
}

beforeEach(async () => {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await redis.flushdb();
  simulatedBuffers.clear();
  clock = new FakeClock(new Date("2026-11-24T03:00:00Z"));
  await startApp();
});

afterEach(async () => {
  await stopApp();
});

afterAll(async () => {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await redis.quit();
  await closeDb(db);
});

async function expectNoBufferedFrame(client: TestClient, frameType: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
  expect(client.messages.filter((message) => message["t"] === frameType)).toEqual([]);
}

describe("WS gateway handshake and snapshots", () => {
  it("sends hello with limits.max_ch=200 on connect, snap when quote exists, and skips snap when quote is missing (Review Focus 3)", async () => {
    await redis.hset("quote:FPT", "json", makeQuoteJson("FPT", BASE_PX));
    const client = await connectClient();
    const hello = await client.nextMessage("hello", (message) => message["t"] === "hello");
    expect(hello).toMatchObject({
      t: "hello",
      session: "CLOSED",
      limits: { max_ch: 200 },
    });

    client.send({ op: "sub", ch: ["q:FPT", "q:UNTOUCHED"] });
    const snap = await client.nextMessage("snap", (message) => message["t"] === "snap");
    expect(snap).toMatchObject({
      t: "snap",
      ch: "q:FPT",
      d: expect.objectContaining({ sym: "FPT", px: BASE_PX }),
    });
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    expect(client.messages.filter((message) => message["t"] === "snap")).toEqual([]);
  });
});

describe("WS gateway fan-out and ref counting", () => {
  it("coalesces 5 publishes on q:FPT within 1 second into a single q frame with the last price, and forwards only HOSE sys:session events (I-5)", async () => {
    const client = await connectClient();
    await client.nextMessage("hello", (message) => message["t"] === "hello");
    client.send({ op: "sub", ch: ["q:FPT"] });
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));

    // The batcher sends the first quote on the next tick; only later ones wait out the 1 s window.
    // Consume that leading frame first so the real 50 ms tick cannot split the burst below.
    await redis.publish("q:FPT", makeQuoteJson("FPT", BASE_PX));
    await client.nextMessage("leading q", (message) => message["t"] === "q");

    for (let index = 1; index <= QUOTE_COUNT; index += 1) {
      await redis.publish("q:FPT", makeQuoteJson("FPT", BASE_PX + index * PRICE_STEP));
    }
    await expectNoBufferedFrame(client, "q");
    clock.advance(ONE_SECOND_MS);

    const quoteFrame = await client.nextMessage("q", (message) => message["t"] === "q");
    expect(quoteFrame).toMatchObject({
      t: "q",
      d: [["FPT", BASE_PX + QUOTE_COUNT * PRICE_STEP, QUOTE_COUNT * PRICE_STEP, QUOTE_CHG_PCT, QUOTE_VOL]],
    });
    await expectNoBufferedFrame(client, "q");

    await redis.publish(
      "sys:session",
      JSON.stringify({ v: 1, kind: "session", market: "BINANCE", phase: "BREAK", ts: clock.now().getTime() }),
    );
    await redis.publish(
      "sys:session",
      JSON.stringify({ v: 1, kind: "session", market: "HOSE", phase: "CONT", ts: clock.now().getTime() }),
    );
    const sysFrame = await client.nextMessage("sys", (message) => message["t"] === "sys");
    expect(sysFrame).toEqual({ t: "sys", session: "CONT" });
    expect(client.messages.filter((message) => message["t"] === "sys")).toEqual([]);
  });

  it("unsubscribes Valkey channel when all clients unsub or disconnect (Review Focus 2)", async () => {
    const c1 = await connectClient();
    const c2 = await connectClient();
    await c1.nextMessage("c1-hello", (message) => message["t"] === "hello");
    await c2.nextMessage("c2-hello", (message) => message["t"] === "hello");

    c1.send({ op: "sub", ch: ["q:FPT"] });
    c2.send({ op: "sub", ch: ["q:FPT"] });
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));

    const activeBefore = (await redis.pubsub("CHANNELS", "q:FPT")) as string[];
    expect(activeBefore).toEqual(["q:FPT"]);

    c1.send({ op: "unsub", ch: ["q:FPT"] });
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    expect(await redis.pubsub("CHANNELS", "q:FPT")).toEqual(["q:FPT"]);

    c2.send({ op: "unsub", ch: ["q:FPT"] });
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    expect(await redis.pubsub("CHANNELS", "q:FPT")).toEqual([]);
  });
});

describe("WS gateway concurrent sub/unsub and close race", () => {
  it("serializes sub/unsub messages and never leaks Valkey subscriptions when a client closes mid-sub", async () => {
    const { cookie, userId } = await createVerifiedUser("racer");
    const c1 = await connectClient({ cookie });
    await c1.nextMessage("racer-hello", (message) => message["t"] === "hello");

    c1.send({ op: "sub", ch: [`user:${userId}`, "q:RACE1"] });
    c1.send({ op: "unsub", ch: ["q:RACE1"] });
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    expect(await redis.pubsub("CHANNELS", "q:RACE1")).toEqual([]);

    const c2 = await connectClient({ cookie });
    await c2.nextMessage("racer2-hello", (message) => message["t"] === "hello");
    c2.send({ op: "sub", ch: [`user:${userId}`, "q:RACE2"] });
    c2.socket.close();
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    expect(await redis.pubsub("CHANNELS", "q:RACE2")).toEqual([]);
  });
});

describe("WS gateway chart layout events", () => {
  it("forwards the chart layout version on the owner's event frame", async () => {
    const { cookie, userId } = await createVerifiedUser("chart-layout");
    const client = await connectClient({ cookie });
    await client.nextMessage("layout-owner-hello", (message) => message["t"] === "hello");
    const channel = `user:${userId}`;
    client.send({ op: "sub", ch: [channel] });
    await vi.waitFor(async () => { expect((await redis.pubsub("NUMSUB", channel))[1]).toBe(1); });
    const version = 2;
    await redis.publish(channel, JSON.stringify({ evt: "chart_layout_changed", id: "FPT", version }));
    expect(await client.nextMessage("layout-changed", (message) => message["t"] === "evt"))
      .toEqual({ t: "evt", kind: "chart_layout_changed", id: "FPT", version });
  });
});

describe("WS gateway user channel and session expiry", () => {
  it("rejects guest user:<id> subscription, delivers evt to verified owner, and drops user:<id> when session expires (Review Focus 5)", async () => {
    const { cookie, userId, sessionId } = await createVerifiedUser("alice");
    const guest = await connectClient();
    await guest.nextMessage("guest-hello", (message) => message["t"] === "hello");
    guest.send({ op: "sub", ch: [`user:${userId}`] });
    expect(await guest.nextMessage("guest-err", (message) => message["t"] === "err")).toMatchObject({
      t: "err",
      code: "bad_channel",
    });

    const userClient = await connectClient({ cookie });
    await userClient.nextMessage("user-hello", (message) => message["t"] === "hello");
    userClient.send({ op: "sub", ch: [`user:${userId}`, "q:FPT"] });
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));

    await redis.publish(
      `user:${userId}`,
      JSON.stringify({ evt: "watchlist_changed", id: "11111111-1111-4111-8111-111111111111", version: 2 }),
    );
    const eventFrame = await userClient.nextMessage("user-evt-1", (message) => message["t"] === "evt");
    expect(eventFrame).toEqual({
      t: "evt",
      kind: "watchlist_changed",
      id: "11111111-1111-4111-8111-111111111111",
    });

    await db.deleteFrom("sessions").where("id", "=", sessionId).execute();
    for (let step = 0; step < RECHECK_STEPS; step += 1) {
      clock.advance(THIRTY_SECONDS_MS);
      userClient.send({ op: "ping", t: clock.now().getTime() });
      await userClient.nextMessage(`user-pong-${step}`, (message) => message["t"] === "pong");
    }
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    expect(await redis.pubsub("CHANNELS", `user:${userId}`)).toEqual([]);

    await redis.publish(
      `user:${userId}`,
      JSON.stringify({ evt: "watchlist_changed", id: "22222222-2222-4222-8222-222222222222", version: 3 }),
    );
    await redis.publish("q:FPT", makeQuoteJson("FPT", BASE_PX + PRICE_BUMP));
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    clock.advance(ONE_SECOND_MS);

    const marketFrame = await userClient.nextMessage("user-q", (message) => message["t"] === "q");
    expect(marketFrame["t"]).toBe("q");
    expect(userClient.messages.filter((message) => message["t"] === "evt")).toEqual([]);
  });
});

async function waitForSubscriber(channel: string): Promise<void> {
  const deadline = Date.now() + TEN_SECONDS_MS;
  while (Date.now() < deadline) {
    const counts = (await redis.pubsub("NUMSUB", channel)) as [string, number];
    if (Number(counts[1]) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for subscriber on ${channel}`);
}

describe("WS gateway notification events", () => {
  it("forwards notification user events on user:{id} as evt frames", async () => {
    const { userId, cookie } = await createVerifiedUser("ws-notif-evt");
    const userClient = await connectClient({ cookie });
    await userClient.nextMessage("notif-hello", (message) => message["t"] === "hello");
    const channel = `user:${userId}`;
    userClient.send({ op: "sub", ch: [channel] });
    await waitForSubscriber(channel);

    const notifId = "33333333-3333-4333-8333-333333333333";
    await redis.publish(
      channel,
      JSON.stringify({ evt: "notification", id: notifId, type: "margin_warning" }),
    );
    const frame = await userClient.nextMessage("notif-evt", (message) => message["t"] === "evt");
    expect(frame).toEqual({ t: "evt", kind: "notification", id: notifId });
  });
});

describe("WS gateway backpressure and idle timeout", () => {
  it("closes a slow client with code 4008 after 10 s over 4 MB while healthy clients keep receiving (Review Focus 1)", async () => {
    const slow = await connectClient();
    const fast = await connectClient();
    const slowHello = await slow.nextMessage("slow-hello", (message) => message["t"] === "hello");
    await fast.nextMessage("fast-hello", (message) => message["t"] === "hello");
    const slowSid = String(slowHello["sid"]);

    slow.send({ op: "sub", ch: ["q:FPT"] });
    fast.send({ op: "sub", ch: ["q:FPT"] });
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));

    simulatedBuffers.set(slowSid, FOUR_POINT_ONE_MB);
    await redis.publish("q:FPT", makeQuoteJson("FPT", BASE_PX + PRICE_STEP));
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    clock.advance(ONE_SECOND_MS);

    expect(await fast.nextMessage("fast-q", (message) => message["t"] === "q")).toMatchObject({ t: "q" });
    expect(slow.messages.filter((message) => message["t"] === "q")).toEqual([]);

    clock.advance(TEN_SECONDS_MS);
    const closed = await slow.waitForClose();
    expect(closed.code).toBe(BACKPRESSURE_CLOSE_CODE);
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    fast.send({ op: "unsub", ch: ["q:FPT"] });
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    expect(await redis.pubsub("CHANNELS", "q:FPT")).toEqual([]);
  });

  it("answers malformed JSON with err bad_channel without dropping the connection, and closes after 60 s idle", async () => {
    const client = await connectClient();
    await client.nextMessage("hello", (message) => message["t"] === "hello");

    client.sendRaw("{not-valid-json");
    const errorFrame = await client.nextMessage("err", (message) => message["t"] === "err");
    expect(errorFrame).toMatchObject({ t: "err", code: "bad_channel" });

    clock.advance(SIXTY_SECONDS_MS);
    const closed = await client.waitForClose();
    expect(closed.code).toBeGreaterThan(0);
  });
});

describe("WS gateway per-IP guest limit behind a proxy (C-2)", () => {
  const GUEST_LIMIT = 5;

  async function openGuests(count: number, clientIp: string): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      const guest = await connectClient({ clientIp });
      await guest.nextMessage(`guest-${clientIp}-${index}-hello`, (message) => message["t"] === "hello");
    }
  }

  it("ignores CF-Connecting-IP while TRUST_PROXY is off, so the 6th guest from one peer is refused", async () => {
    await openGuests(GUEST_LIMIT, "203.0.113.1");
    const sixth = await connectClient({ clientIp: "203.0.113.2" });
    expect((await sixth.waitForClose()).code).toBe(POLICY_VIOLATION_CLOSE_CODE);
  });

  it("ignores CF-Connecting-IP when TRUST_PROXY lists a different proxy than the socket peer (R-1)", async () => {
    await stopApp();
    await startApp({ trustProxy: "10.0.0.5" });
    for (let index = 0; index < GUEST_LIMIT; index += 1) {
      const guest = await connectClient({ clientIp: `198.51.100.${index}` });
      await guest.nextMessage(`spoof-${index}-hello`, (message) => message["t"] === "hello");
    }
    const sixth = await connectClient({ clientIp: "198.51.100.99" });
    expect((await sixth.waitForClose()).code).toBe(POLICY_VIOLATION_CLOSE_CODE);
  });

  it("keys guests by CF-Connecting-IP when the socket peer is a listed proxy: the 6th from one IP is refused, another IP still connects", async () => {
    await stopApp();
    await startApp({ trustProxy: "127.0.0.1" });
    await openGuests(GUEST_LIMIT, "203.0.113.7");

    const sixth = await connectClient({ clientIp: "203.0.113.7" });
    expect((await sixth.waitForClose()).code).toBe(POLICY_VIOLATION_CLOSE_CODE);

    const otherIp = await connectClient({ clientIp: "203.0.113.8" });
    expect(await otherIp.nextMessage("other-ip-hello", (message) => message["t"] === "hello")).toMatchObject({
      t: "hello",
    });
  });
});

describe("WS gateway command validation and payload cap (C-3)", () => {
  const OVERSIZED_FRAME_BYTES = 20_000;
  const MESSAGE_TOO_BIG_CLOSE_CODE = 1009;
  const OVER_LIMIT_CHANNELS = 201;
  const MAX_ERR_MESSAGE_LENGTH = 200;
  const JUNK_REPEAT = 50;

  it("closes a connection that sends a frame above maxPayload with 1009", async () => {
    const client = await connectClient();
    await client.nextMessage("hello", (message) => message["t"] === "hello");
    client.sendRaw(JSON.stringify({ op: "sub", ch: ["q:FPT"], pad: "x".repeat(OVERSIZED_FRAME_BYTES) }));
    expect((await client.waitForClose()).code).toBe(MESSAGE_TOO_BIG_CLOSE_CODE);
  });

  it("answers a sub with more than 200 channels with one capped too_many_channels err and subscribes nothing", async () => {
    const client = await connectClient();
    await client.nextMessage("hello", (message) => message["t"] === "hello");
    const channels = Array.from({ length: OVER_LIMIT_CHANNELS }, (_unused, index) => `q:S${index}`);
    client.send({ op: "sub", ch: channels });

    const errorFrame = await client.nextMessage("err", (message) => message["t"] === "err");
    expect(errorFrame).toMatchObject({ t: "err", code: "too_many_channels" });
    expect(String(errorFrame["msg"]).length).toBeLessThan(MAX_ERR_MESSAGE_LENGTH);
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    expect(client.messages.filter((message) => message["t"] === "err")).toEqual([]);
    expect(await redis.pubsub("CHANNELS", "q:S*")).toEqual([]);
    expect(client.socket.readyState).toBe(WebSocket.OPEN);
  });

  it("rejects a sub with one invalid channel as a whole with a single bad_channel err that does not echo the input", async () => {
    const client = await connectClient();
    await client.nextMessage("hello", (message) => message["t"] === "hello");
    client.send({ op: "sub", ch: ["q:FPT", `q:${"lower-case-junk".repeat(JUNK_REPEAT)}`] });

    const errorFrame = await client.nextMessage("err", (message) => message["t"] === "err");
    expect(errorFrame).toEqual({ t: "err", code: "bad_channel", msg: "Invalid command" });
    expect(await redis.pubsub("CHANNELS", "q:FPT")).toEqual([]);
  });
});

describe("WS gateway Origin check before upgrade (I-3)", () => {
  const HTTP_FORBIDDEN = 403;

  function upgradeStatus(headers: Record<string, string>): Promise<number> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl, { headers });
      openClients.push(socket);
      socket.once("unexpected-response", (_request, response) => {
        resolve(response.statusCode ?? 0);
        socket.terminate();
      });
      socket.once("open", () => reject(new Error("Upgrade unexpectedly accepted")));
      // terminate() during the refused handshake emits an expected abort error; the status is the assertion.
      socket.once("error", () => undefined);
    });
  }

  it("refuses a mismatched Origin with 403 before the upgrade", async () => {
    expect(await upgradeStatus({ origin: "http://evil.test" })).toBe(HTTP_FORBIDDEN);
  });

  it("refuses a missing Origin with 403 by default, with or without a session cookie", async () => {
    expect(await upgradeStatus({})).toBe(HTTP_FORBIDDEN);
    const { cookie } = await createVerifiedUser("no-origin");
    expect(await upgradeStatus({ cookie })).toBe(HTTP_FORBIDDEN);
  });

  it("admits a cookie-less client without Origin only when WS_ALLOW_MISSING_ORIGIN is on", async () => {
    await stopApp();
    await startApp({ wsAllowMissingOrigin: true });
    const guest = await connectClient({ origin: null });
    expect(await guest.nextMessage("no-origin-hello", (message) => message["t"] === "hello")).toMatchObject({
      t: "hello",
    });
    const { cookie } = await createVerifiedUser("no-origin-cookie");
    expect(await upgradeStatus({ cookie })).toBe(HTTP_FORBIDDEN);
  });
});

describe("WS gateway per-connection error boundary (C-4 / I-2)", () => {
  const INTERNAL_ERROR_CLOSE_CODE = 1011;

  it("closes with 1011 when Valkey refuses a SUBSCRIBE and releases the channel ref", async () => {
    await stopApp();
    await startApp({
      wrapSubscriber: (real) =>
        ({
          on: real.on.bind(real),
          unsubscribe: real.unsubscribe.bind(real),
          subscribe: async (channel: string) => {
            if (channel === "q:BROKEN") throw new Error("simulated Valkey SUBSCRIBE failure");
            return real.subscribe(channel);
          },
        }) as unknown as SubscriberConnection,
    });
    const client = await connectClient();
    await client.nextMessage("hello", (message) => message["t"] === "hello");
    client.send({ op: "sub", ch: ["q:BROKEN"] });
    expect((await client.waitForClose()).code).toBe(INTERNAL_ERROR_CLOSE_CODE);

    const healthy = await connectClient();
    await healthy.nextMessage("healthy-hello", (message) => message["t"] === "hello");
    healthy.send({ op: "sub", ch: ["q:FPT"] });
    await new Promise((resolve) => setTimeout(resolve, SHORT_WAIT_MS));
    expect(await redis.pubsub("CHANNELS", "q:FPT")).toEqual(["q:FPT"]);
  });
});

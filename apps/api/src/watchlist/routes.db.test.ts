import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";
import { userChannel } from "./publish.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;

const APP_ORIGIN = "http://app.test";
const WATCHLISTS_PATH = "/watchlists";
const EMAIL_DOMAIN = "@watchlist-test.example";
const SYMBOL_PREFIX = "WLT";
const SYMBOL_COUNT = 101;
const SYMBOL_DIGITS = 3;
const MAX_SYMBOLS = 100;
const MAX_LISTS = 10;
const CONCURRENT_POSTS = 15;
const ONE_SECOND_MS = 1000;
const MESSAGE_TIMEOUT_MS = 2000;
const HTTP = {
  ok: 200,
  unauthorized: 401,
  created: 201,
  noContent: 204,
  badRequest: 400,
  forbidden: 403,
  notFound: 404,
  preconditionFailed: 412,
  unprocessable: 422,
  preconditionRequired: 428,
} as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clock: FakeClock;

const symbolAt = (index: number): string => `${SYMBOL_PREFIX}${String(index).padStart(SYMBOL_DIGITS, "0")}`;
const SYMBOL = {
  alpha: `${SYMBOL_PREFIX}ALPHA`,
  bravo: `${SYMBOL_PREFIX}BRAVO`,
  charlie: `${SYMBOL_PREFIX}CHARLIE`,
  delta: `${SYMBOL_PREFIX}DELTA`,
  echo: `${SYMBOL_PREFIX}ECHO`,
  foxtrot: `${SYMBOL_PREFIX}FOXTROT`,
} as const;
const US_FIXTURE_SYMBOL = `${SYMBOL_PREFIX}US.US`;
const symbols = (count: number): string[] => Array.from({ length: count }, (_, index) => symbolAt(index));

interface CallOptions {
  readonly body?: object;
  readonly cookie?: string;
  readonly ifMatch?: string;
}

async function call(method: InjectOptions["method"], path: string, options: CallOptions = {}) {
  const headers: Record<string, string> = { origin: APP_ORIGIN };
  if (options.cookie !== undefined) headers["cookie"] = options.cookie;
  if (options.ifMatch !== undefined) headers["if-match"] = options.ifMatch;
  return app.inject({
    method,
    url: `${API_PREFIX}${path}`,
    headers,
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

async function createUserCookie(name: string, emailVerified: boolean): Promise<string> {
  const email = `${name}${EMAIL_DOMAIN}`;
  const created = await db
    .insertInto("users")
    .values({
      email,
      password_hash: "unused",
      nickname: name,
      terms_accepted_at: clock.now(),
      email_verified_at: emailVerified ? clock.now() : null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const token = `${name}-session-token`;
  await db
    .insertInto("sessions")
    .values({
      user_id: created.id,
      token_hash: hashToken(token),
      last_seen_at: clock.now(),
      created_at: clock.now(),
      ip: "10.0.0.1",
    })
    .execute();
  return `gt_session=${token}`;
}

async function userIdOf(name: string): Promise<string> {
  const row = await db
    .selectFrom("users")
    .select("id")
    .where("email", "=", `${name}${EMAIL_DOMAIN}`)
    .executeTakeFirstOrThrow();
  return row.id;
}

async function createList(cookie: string, name = "Main", listSymbols: string[] = []) {
  return call("POST", WATCHLISTS_PATH, { cookie, body: { name, symbols: listSymbols } });
}

function bodyOf(response: LightMyRequestResponse) {
  return response.json<{ id: string; version: number; name: string; items: { symbol: string; position: number; tradable: boolean }[] }>();
}

async function cleanUp(): Promise<void> {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await db.deleteFrom("instruments").where("symbol", "like", `${SYMBOL_PREFIX}%`).execute();
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${TEST_VALKEY_DB}; refusing to flush another db`);
  }
});

beforeEach(async () => {
  await cleanUp();
  await db
    .insertInto("instruments")
    .values([...symbols(SYMBOL_COUNT), ...Object.values(SYMBOL)].map((symbol) => ({ symbol, exchange: "HOSE", kind: "stock", price_scale: 2 })))
    .execute();
  await redis.flushdb();
  clock = new FakeClock(new Date("2026-11-24T03:00:00Z"));
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: clock.now, appOrigin: APP_ORIGIN });
  await app.ready();
});

afterAll(async () => {
  await cleanUp();
  await redis.quit();
  await closeDb(db);
});

describe("access", () => {
  it("answers a guest with 401 and an unverified user with 403 EMAIL_NOT_VERIFIED", async () => {
    expect((await call("GET", WATCHLISTS_PATH)).statusCode).toBe(HTTP.unauthorized);
    const cookie = await createUserCookie("unverified", false);
    const response = await call("GET", WATCHLISTS_PATH, { cookie });
    expect(response.statusCode).toBe(HTTP.forbidden);
    expect(response.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    expect((await createList(cookie)).statusCode).toBe(HTTP.forbidden);
  });

  it("hides another user's watchlist behind 404 for read, replace and delete", async () => {
    const owner = await createUserCookie("owner", true);
    const intruder = await createUserCookie("intruder", true);
    const { id } = bodyOf(await createList(owner));
    const write = { name: "Mine", symbols: [] };
    expect((await call("GET", `/watchlists/${id}`, { cookie: intruder })).statusCode).toBe(HTTP.notFound);
    expect((await call("PUT", `/watchlists/${id}`, { cookie: intruder, body: write, ifMatch: "1" })).statusCode).toBe(HTTP.notFound);
    expect((await call("DELETE", `/watchlists/${id}`, { cookie: intruder, ifMatch: "1" })).statusCode).toBe(HTTP.notFound);
    expect((await call("GET", `/watchlists/${id}`, { cookie: owner })).statusCode).toBe(HTTP.ok);
  });
});

describe("create and read", () => {
  it("creates version 1 with ordered items and an ETag, listed oldest first", async () => {
    const cookie = await createUserCookie("alice", true);
    const first = await createList(cookie, "First", [SYMBOL.charlie, SYMBOL.alpha, SYMBOL.bravo]);
    clock.advance(ONE_SECOND_MS);
    await createList(cookie, "Second");
    expect(first.statusCode).toBe(HTTP.created);
    expect(first.headers["etag"]).toBe('"1"');
    expect(bodyOf(first)).toMatchObject({ version: 1, name: "First" });
    expect(bodyOf(first).items).toEqual([
      { symbol: SYMBOL.charlie, position: 0, tradable: true, market: "vn", currency: "VND", priceScale: 2 },
      { symbol: SYMBOL.alpha, position: 1, tradable: true, market: "vn", currency: "VND", priceScale: 2 },
      { symbol: SYMBOL.bravo, position: 2, tradable: true, market: "vn", currency: "VND", priceScale: 2 },
    ]);
    const listed = (await call("GET", WATCHLISTS_PATH, { cookie })).json<{ watchlists: { name: string }[] }>();
    expect(listed.watchlists.map((list) => list.name)).toEqual(["First", "Second"]);
  });

  it("rejects the 11th list with 422 WATCHLIST_LIMIT", async () => {
    const cookie = await createUserCookie("limit", true);
    for (let index = 0; index < MAX_LISTS; index += 1) {
      expect((await createList(cookie, `List ${index}`)).statusCode).toBe(HTTP.created);
    }
    const response = await createList(cookie, "One too many");
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "WATCHLIST_LIMIT" });
  });

  it("holds the 10-list cap under concurrent POSTs", async () => {
    const cookie = await createUserCookie("race", true);
    const responses = await Promise.all(
      Array.from({ length: CONCURRENT_POSTS }, (_, index) => createList(cookie, `Race ${index}`)),
    );
    expect(responses.filter((response) => response.statusCode === HTTP.created)).toHaveLength(MAX_LISTS);
    expect(responses.filter((response) => response.statusCode === HTTP.unprocessable)).toHaveLength(
      CONCURRENT_POSTS - MAX_LISTS,
    );
    const stored = await db.selectFrom("watchlists").select("id").where("user_id", "=", await userIdOf("race")).execute();
    expect(stored).toHaveLength(MAX_LISTS);
  });

  it("rejects an unknown symbol with 422 UNKNOWN_SYMBOL", async () => {
    const cookie = await createUserCookie("unknown", true);
    const response = await createList(cookie, "Bad", ["ZZZZ"]);
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "UNKNOWN_SYMBOL" });
  });
});

describe("replace limits and headers", () => {
  it("replaces name and symbols in order, bumping the version", async () => {
    const cookie = await createUserCookie("replace", true);
    const { id } = bodyOf(await createList(cookie, "Old", [SYMBOL.alpha]));
    const response = await call("PUT", `/watchlists/${id}`, {
      cookie,
      ifMatch: '"1"',
      body: { name: "New", symbols: [SYMBOL.foxtrot, SYMBOL.delta] },
    });
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.headers["etag"]).toBe('"2"');
    expect(bodyOf(response)).toMatchObject({ name: "New", version: 2 });
    expect(bodyOf(response).items.map((item) => [item.symbol, item.position])).toEqual([
      [SYMBOL.foxtrot, 0],
      [SYMBOL.delta, 1],
    ]);
  });

  it("accepts a bare integer If-Match", async () => {
    const cookie = await createUserCookie("bare", true);
    const { id } = bodyOf(await createList(cookie));
    const response = await call("PUT", `/watchlists/${id}`, { cookie, ifMatch: "1", body: { name: "A", symbols: [] } });
    expect(response.statusCode).toBe(HTTP.ok);
  });

  it("accepts 100 symbols and rejects 101 with 400", async () => {
    const cookie = await createUserCookie("big", true);
    const { id } = bodyOf(await createList(cookie));
    const ok = await call("PUT", `/watchlists/${id}`, { cookie, ifMatch: "1", body: { name: "Big", symbols: symbols(MAX_SYMBOLS) } });
    expect(ok.statusCode).toBe(HTTP.ok);
    expect(bodyOf(ok).items).toHaveLength(MAX_SYMBOLS);
    const tooMany = await call("PUT", `/watchlists/${id}`, { cookie, ifMatch: "2", body: { name: "Big", symbols: symbols(SYMBOL_COUNT) } });
    expect(tooMany.statusCode).toBe(HTTP.badRequest);
    expect(tooMany.json()).toMatchObject({ code: "VALIDATION_FAILED" });
  });

});

describe("If-Match handling", () => {
  it("answers a missing If-Match with 428 and a malformed one with 400", async () => {
    const cookie = await createUserCookie("header", true);
    const { id } = bodyOf(await createList(cookie));
    const body = { name: "A", symbols: [] };
    const missing = await call("PUT", `/watchlists/${id}`, { cookie, body });
    expect(missing.statusCode).toBe(HTTP.preconditionRequired);
    expect(missing.json()).toMatchObject({ code: "PRECONDITION_REQUIRED" });
    for (const ifMatch of ["abc", "*", '"1"x', "0", "-1"]) {
      const malformed = await call("PUT", `/watchlists/${id}`, { cookie, body, ifMatch });
      expect(malformed.statusCode, ifMatch).toBe(HTTP.badRequest);
      expect(malformed.json()).toMatchObject({ code: "VALIDATION_FAILED" });
    }
  });

  it("answers a stale version from a second tab with 412 and currentVersion (Review Focus 2)", async () => {
    const cookie = await createUserCookie("tabs", true);
    const { id } = bodyOf(await createList(cookie, "Shared", [SYMBOL.alpha]));
    const firstTab = await call("PUT", `/watchlists/${id}`, { cookie, ifMatch: "1", body: { name: "Tab one", symbols: [SYMBOL.bravo] } });
    expect(firstTab.statusCode).toBe(HTTP.ok);
    const secondTab = await call("PUT", `/watchlists/${id}`, { cookie, ifMatch: "1", body: { name: "Tab two", symbols: [SYMBOL.charlie] } });
    expect(secondTab.statusCode).toBe(HTTP.preconditionFailed);
    expect(secondTab.headers["content-type"]).toContain("application/problem+json");
    expect(secondTab.json()).toMatchObject({ status: 412, code: "WATCHLIST_VERSION_CONFLICT", currentVersion: 2 });
    const stored = bodyOf(await call("GET", `/watchlists/${id}`, { cookie }));
    expect(stored).toMatchObject({ name: "Tab one", version: 2 });
  });

});

describe("replace concurrency and status", () => {
  it("lets exactly one of two racing PUTs with the same version win", async () => {
    const cookie = await createUserCookie("racing", true);
    const { id } = bodyOf(await createList(cookie));
    const responses = await Promise.all(
      ["A", "B"].map((name) => call("PUT", `/watchlists/${id}`, { cookie, ifMatch: "1", body: { name, symbols: [] } })),
    );
    expect(responses.map((response) => response.statusCode).sort()).toEqual([HTTP.ok, HTTP.preconditionFailed]);
  });

});

describe("tradable flag", () => {
  it("keeps a delisted symbol in the list, flagged tradable: false", async () => {
    const cookie = await createUserCookie("delisted", true);
    await db.updateTable("instruments").set({ status: "delisted" }).where("symbol", "=", SYMBOL.bravo).execute();
    const { id } = bodyOf(await createList(cookie, "Mixed", [SYMBOL.alpha, SYMBOL.bravo]));
    const stored = bodyOf(await call("GET", `/watchlists/${id}`, { cookie }));
    expect(stored.items).toEqual([
      { symbol: SYMBOL.alpha, position: 0, tradable: true, market: "vn", currency: "VND", priceScale: 2 },
      { symbol: SYMBOL.bravo, position: 1, tradable: false, market: "vn", currency: "VND", priceScale: 2 },
    ]);
  });

  it("returns currency, market, priceScale, and freshness on mixed VN + US watchlist items", async () => {
    const cookie = await createUserCookie("mixed-wl", true);
    const asOf = "2026-11-24T14:30:00.000Z";
    await db
      .insertInto("instruments")
      .values({ symbol: US_FIXTURE_SYMBOL, exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD" })
      .execute();
    await redis.hset(`fresh:${US_FIXTURE_SYMBOL}`, { class: "delayed", asOf });
    const created = await createList(cookie, "Mixed VN+US", [SYMBOL.alpha, US_FIXTURE_SYMBOL]);
    expect(created.statusCode).toBe(HTTP.created);

    const listed = await call("GET", WATCHLISTS_PATH, { cookie });
    expect(listed.statusCode).toBe(HTTP.ok);
    const watchlists = (listed.json() as { watchlists: Array<{ items: unknown[] }> }).watchlists;
    expect(watchlists[0]?.items).toEqual([
      { symbol: SYMBOL.alpha, position: 0, tradable: true, market: "vn", currency: "VND", priceScale: 2 },
      {
        symbol: US_FIXTURE_SYMBOL,
        position: 1,
        tradable: true,
        market: "us",
        currency: "USD",
        priceScale: 2,
        freshness: { class: "delayed", asOf },
      },
    ]);
  });
});

describe("delete", () => {
  it("needs If-Match: 428 without, 412 when stale, 204 when current", async () => {
    const cookie = await createUserCookie("delete", true);
    const { id } = bodyOf(await createList(cookie));
    expect((await call("DELETE", `/watchlists/${id}`, { cookie })).statusCode).toBe(HTTP.preconditionRequired);
    const stale = await call("DELETE", `/watchlists/${id}`, { cookie, ifMatch: "7" });
    expect(stale.statusCode).toBe(HTTP.preconditionFailed);
    expect(stale.json()).toMatchObject({ currentVersion: 1 });
    expect((await call("DELETE", `/watchlists/${id}`, { cookie, ifMatch: '"1"' })).statusCode).toBe(HTTP.noContent);
    expect((await call("GET", `/watchlists/${id}`, { cookie })).statusCode).toBe(HTTP.notFound);
  });
});

describe("a Valkey publish that never settles", () => {
  const PUBLISH_BUDGET_MS = 3000;
  const TEST_TIMEOUT_MS = 6000;

  it("still answers 201 within the publish timeout", async () => {
    const hanging = { publish: () => new Promise<number>(() => undefined) } as unknown as Redis;
    const slowApp = buildApp({ db, redis: hanging, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: clock.now, appOrigin: APP_ORIGIN });
    await slowApp.ready();
    const cookie = await createUserCookie("hang", true);
    const started = Date.now();
    const response = await slowApp.inject({
      method: "POST",
      url: `${API_PREFIX}/watchlists`,
      headers: { origin: APP_ORIGIN, cookie },
      payload: { name: "Main", symbols: [] },
    });
    expect(response.statusCode).toBe(HTTP.created);
    expect(Date.now() - started).toBeLessThan(PUBLISH_BUDGET_MS);
    await slowApp.close();
  }, TEST_TIMEOUT_MS);
});

describe("user events", () => {
  async function nextMessageOn(channel: string, trigger: () => Promise<unknown>): Promise<unknown> {
    const subscriber = new Redis(TEST_VALKEY_URL);
    try {
      await subscriber.subscribe(channel);
      const received = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`No message on ${channel} within ${MESSAGE_TIMEOUT_MS} ms`)), MESSAGE_TIMEOUT_MS);
        subscriber.once("message", (_channel, message) => {
          clearTimeout(timer);
          resolve(message);
        });
      });
      await trigger();
      return JSON.parse(await received);
    } finally {
      subscriber.disconnect();
    }
  }

  it("publishes watchlist_changed on user:{id} after a successful PUT", async () => {
    const cookie = await createUserCookie("events", true);
    const { id } = bodyOf(await createList(cookie));
    const channel = userChannel(await userIdOf("events"));
    const event = await nextMessageOn(channel, () =>
      call("PUT", `/watchlists/${id}`, { cookie, ifMatch: "1", body: { name: "Changed", symbols: [] } }),
    );
    expect(event).toEqual({ evt: "watchlist_changed", id, version: 2 });
  });

  it("still succeeds when the publish fails", async () => {
    const cookie = await createUserCookie("outage", true);
    const failingRedis = { publish: async () => { throw new Error("simulated Valkey outage"); } };
    const brokenApp = buildApp({ db, redis: failingRedis as unknown as Redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: clock.now, appOrigin: APP_ORIGIN });
    await brokenApp.ready();
    const response = await brokenApp.inject({
      method: "POST",
      url: `${API_PREFIX}/watchlists`,
      headers: { origin: APP_ORIGIN, cookie },
      payload: { name: "Quiet", symbols: [] },
    });
    expect(response.statusCode).toBe(HTTP.created);
    await brokenApp.close();
  });
});

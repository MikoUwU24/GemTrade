import {
  SAVED_SCREENS_MAX,
  SCREEN_MAX_CONDITIONS,
  type SavedScreen,
  type SavedScreenList,
  type ScreenResult,
} from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance, InjectOptions } from "fastify";
import { Redis } from "ioredis";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";
import {
  createGoldSnapshotFixture,
  dropGoldSnapshotFixture,
  insertSnapshotRows,
  type SnapshotRowInput,
} from "./test-support.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;

const APP_ORIGIN = "http://app.test";
const EMAIL_DOMAIN = "@saved-screens-test.example";
const SAVED_PATH = "/screener/saved";
const RUN_PATH = "/screener/run";
const BASE_TIME_ISO = "2030-04-02T03:00:00.000Z";
const SNAPSHOT_DATE = "2030-04-01";
const ADVANCE_MS = 60_000;

const SYMBOL_PREFIX = "SCRSV";
const SYMBOL = {
  match: `${SYMBOL_PREFIX}M1`,
  highPe: `${SYMBOL_PREFIX}H1`,
} as const;

const PRICE_SCALE_STOCK = 2;
const TOO_MANY_CONDITIONS = SCREEN_MAX_CONDITIONS + 1;
const OVER_MAX_NAME_LENGTH = 81;
const PE_FILTER_LIMIT = 12;
const ONE_BELOW_LIMIT = SAVED_SCREENS_MAX - 1;
const DUMMY_UUID = "0195f76e-1234-7000-8000-000000000099";

const HTTP = {
  ok: 200,
  created: 201,
  noContent: 204,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
  unprocessableEntity: 422,
  serviceUnavailable: 503,
} as const;

const SAMPLE_QUERY = {
  conditions: [{ field: "pe", op: "lt", value: PE_FILTER_LIMIT }],
  sort: { field: "symbol", direction: "asc" },
  columns: ["pe", "roe"],
} as const;

const SEED_INSTRUMENTS = [
  { symbol: SYMBOL.match, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.highPe, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
] as const;

const SEED_SNAPSHOT_ROWS: readonly SnapshotRowInput[] = [
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.match,
    exchange: "HOSE",
    kind: "stock",
    company_type: "normal",
    industry: "Technology",
    price_date: SNAPSHOT_DATE,
    price: 50_000,
    issue_shares: 1_000_000,
    eps_ttm: 5_000, // PE = 10 (< 12)
    roe: 0.2,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.highPe,
    exchange: "HOSE",
    kind: "stock",
    company_type: "normal",
    industry: "Banking",
    price_date: SNAPSHOT_DATE,
    price: 150_000,
    issue_shares: 1_000_000,
    eps_ttm: 10_000, // PE = 15 (>= 12)
    roe: 0.18,
  },
];

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clock: FakeClock;

interface CallOptions {
  readonly body?: object;
  readonly cookie?: string;
}

async function call(method: InjectOptions["method"], path: string, options: CallOptions = {}) {
  const headers: Record<string, string> = { origin: APP_ORIGIN };
  if (options.cookie !== undefined) headers["cookie"] = options.cookie;
  return app.inject({
    method,
    url: `${API_PREFIX}${path}`,
    headers,
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

async function createUserCookie(name: string, emailVerified: boolean): Promise<string> {
  const created = await db
    .insertInto("users")
    .values({
      email: `${name}${EMAIL_DOMAIN}`,
      password_hash: "unused",
      nickname: name,
      terms_accepted_at: clock.now(),
      email_verified_at: emailVerified ? clock.now() : null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const token = `${name}-saved-screens-token`;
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

async function createSavedScreenViaApi(
  cookie: string,
  name: string,
  overrides: { readonly notifyOnChange?: boolean; readonly query?: object } = {},
): Promise<SavedScreen> {
  const response = await call("POST", SAVED_PATH, {
    cookie,
    body: {
      name,
      query: overrides.query ?? SAMPLE_QUERY,
      ...(overrides.notifyOnChange === undefined ? {} : { notifyOnChange: overrides.notifyOnChange }),
    },
  });
  expect(response.statusCode).toBe(HTTP.created);
  return response.json<SavedScreen>();
}

async function cleanUpRecords(): Promise<void> {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await db.deleteFrom("latest_prices").where("symbol", "like", `${SYMBOL_PREFIX}%`).execute();
  await db.deleteFrom("instruments").where("symbol", "like", `${SYMBOL_PREFIX}%`).execute();
}

async function seedFixture(): Promise<void> {
  await cleanUpRecords();
  await createGoldSnapshotFixture(db);
  await db.insertInto("instruments").values([...SEED_INSTRUMENTS]).execute();
  await insertSnapshotRows(db, SEED_SNAPSHOT_ROWS);
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${TEST_VALKEY_DB}; refusing to flush another db`);
  }
});

beforeEach(async () => {
  await seedFixture();
  await redis.flushdb();
  clock = new FakeClock(new Date(BASE_TIME_ISO));
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: clock.now,
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
});

afterEach(async () => {
  await app?.close();
});

afterAll(async () => {
  try {
    await dropGoldSnapshotFixture(db);
    await cleanUpRecords();
  } finally {
    await redis.quit();
    await closeDb(db);
  }
});

describe("saved screens — auth and verification", () => {
  it("rejects unauthenticated requests with 401 UNAUTHENTICATED", async () => {
    const responses = await Promise.all([
      call("GET", SAVED_PATH),
      call("POST", SAVED_PATH, { body: { name: "Guest", query: SAMPLE_QUERY } }),
      call("GET", `${SAVED_PATH}/${DUMMY_UUID}`),
      call("PUT", `${SAVED_PATH}/${DUMMY_UUID}`, { body: { name: "Guest", query: SAMPLE_QUERY } }),
      call("DELETE", `${SAVED_PATH}/${DUMMY_UUID}`),
      call("POST", `${SAVED_PATH}/${DUMMY_UUID}/run`),
    ]);

    for (const response of responses) {
      expect(response.statusCode).toBe(HTTP.unauthorized);
      expect(response.json()).toMatchObject({ code: "UNAUTHENTICATED" });
    }
  });

  it("rejects unverified users with 403 EMAIL_NOT_VERIFIED", async () => {
    const unverifiedCookie = await createUserCookie("unverified-saver", false);

    const listResponse = await call("GET", SAVED_PATH, { cookie: unverifiedCookie });
    expect(listResponse.statusCode).toBe(HTTP.forbidden);
    expect(listResponse.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });

    const createResponse = await call("POST", SAVED_PATH, {
      cookie: unverifiedCookie,
      body: { name: "Unverified", query: SAMPLE_QUERY },
    });
    expect(createResponse.statusCode).toBe(HTTP.forbidden);
    expect(createResponse.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  });
});

describe("saved screens — CRUD", () => {
  it("supports create, list, get, update, and delete", async () => {
    const cookie = await createUserCookie("crud-owner", true);

    const createdResponse = await call("POST", SAVED_PATH, {
      cookie,
      body: { name: "  Value Picks  ", query: SAMPLE_QUERY },
    });
    expect(createdResponse.statusCode).toBe(HTTP.created);
    const created = createdResponse.json<SavedScreen>();
    expect(created.name).toBe("Value Picks");
    expect(created.notifyOnChange).toBe(false);
    expect(created.createdAt).toBe(BASE_TIME_ISO);
    expect(created.updatedAt).toBe(BASE_TIME_ISO);

    const listResponse = await call("GET", SAVED_PATH, { cookie });
    expect(listResponse.statusCode).toBe(HTTP.ok);
    expect(listResponse.json<SavedScreenList>().screens).toEqual([created]);

    const getResponse = await call("GET", `${SAVED_PATH}/${created.id}`, { cookie });
    expect(getResponse.statusCode).toBe(HTTP.ok);
    expect(getResponse.json<SavedScreen>()).toEqual(created);

    clock.advance(ADVANCE_MS);
    const updatedResponse = await call("PUT", `${SAVED_PATH}/${created.id}`, {
      cookie,
      body: {
        name: "Value Picks",
        query: { conditions: [], sort: { field: "symbol", direction: "asc" }, columns: ["pe"] },
        notifyOnChange: true,
      },
    });
    expect(updatedResponse.statusCode).toBe(HTTP.ok);
    const updated = updatedResponse.json<SavedScreen>();
    expect(updated.notifyOnChange).toBe(true);
    expect(updated.updatedAt).not.toBe(created.updatedAt);

    const deleteResponse = await call("DELETE", `${SAVED_PATH}/${created.id}`, { cookie });
    expect(deleteResponse.statusCode).toBe(HTTP.noContent);

    const afterDelete = await call("GET", `${SAVED_PATH}/${created.id}`, { cookie });
    expect(afterDelete.statusCode).toBe(HTTP.notFound);
    expect(afterDelete.json()).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("saved screens — validation", () => {

  it("rejects 11 conditions and invalid names with 400 VALIDATION_FAILED", async () => {
    const cookie = await createUserCookie("validator-owner", true);
    const tooManyConditions = Array.from({ length: TOO_MANY_CONDITIONS }, () => ({
      field: "pe",
      op: "lt",
      value: PE_FILTER_LIMIT,
    }));

    const postTooMany = await call("POST", SAVED_PATH, {
      cookie,
      body: { name: "Too many", query: { conditions: tooManyConditions } },
    });
    expect(postTooMany.statusCode).toBe(HTTP.badRequest);
    expect(postTooMany.json()).toMatchObject({ code: "VALIDATION_FAILED" });

    const postBlank = await call("POST", SAVED_PATH, {
      cookie,
      body: { name: "   ", query: SAMPLE_QUERY },
    });
    expect(postBlank.statusCode).toBe(HTTP.badRequest);

    const postLong = await call("POST", SAVED_PATH, {
      cookie,
      body: { name: "x".repeat(OVER_MAX_NAME_LENGTH), query: SAMPLE_QUERY },
    });
    expect(postLong.statusCode).toBe(HTTP.badRequest);

    const existing = await createSavedScreenViaApi(cookie, "Valid Screen");
    const putTooMany = await call("PUT", `${SAVED_PATH}/${existing.id}`, {
      cookie,
      body: { name: "Valid Screen", query: { conditions: tooManyConditions } },
    });
    expect(putTooMany.statusCode).toBe(HTTP.badRequest);
    expect(putTooMany.json()).toMatchObject({ code: "VALIDATION_FAILED" });
  });
});

describe("saved screens — ownership and duplicate names", () => {
  it("returns 404 for another user on GET, PUT, DELETE, and run", async () => {
    const ownerCookie = await createUserCookie("screen-owner", true);
    const otherCookie = await createUserCookie("screen-other", true);
    const owned = await createSavedScreenViaApi(ownerCookie, "Private Screen");

    const otherList = await call("GET", SAVED_PATH, { cookie: otherCookie });
    expect(otherList.statusCode).toBe(HTTP.ok);
    expect(otherList.json<SavedScreenList>().screens).toEqual([]);

    const getOther = await call("GET", `${SAVED_PATH}/${owned.id}`, { cookie: otherCookie });
    const putOther = await call("PUT", `${SAVED_PATH}/${owned.id}`, {
      cookie: otherCookie,
      body: { name: "Hijack", query: SAMPLE_QUERY },
    });
    const deleteOther = await call("DELETE", `${SAVED_PATH}/${owned.id}`, { cookie: otherCookie });
    const runOther = await call("POST", `${SAVED_PATH}/${owned.id}/run`, { cookie: otherCookie });

    for (const response of [getOther, putOther, deleteOther, runOther]) {
      expect(response.statusCode).toBe(HTTP.notFound);
      expect(response.json()).toMatchObject({ code: "NOT_FOUND" });
    }
  });

  it("returns 409 SCREEN_NAME_TAKEN on duplicate name for same user (POST and PUT) but allows different users", async () => {
    const ownerCookie = await createUserCookie("dup-owner", true);
    const otherCookie = await createUserCookie("dup-other", true);

    const first = await createSavedScreenViaApi(ownerCookie, "Alpha");
    const second = await createSavedScreenViaApi(ownerCookie, "Beta");

    const duplicatePost = await call("POST", SAVED_PATH, {
      cookie: ownerCookie,
      body: { name: "Alpha", query: SAMPLE_QUERY },
    });
    expect(duplicatePost.statusCode).toBe(HTTP.conflict);
    expect(duplicatePost.json()).toMatchObject({ code: "SCREEN_NAME_TAKEN" });

    const duplicatePut = await call("PUT", `${SAVED_PATH}/${second.id}`, {
      cookie: ownerCookie,
      body: { name: first.name, query: SAMPLE_QUERY },
    });
    expect(duplicatePut.statusCode).toBe(HTTP.conflict);
    expect(duplicatePut.json()).toMatchObject({ code: "SCREEN_NAME_TAKEN" });

    const otherSameName = await call("POST", SAVED_PATH, {
      cookie: otherCookie,
      body: { name: "Alpha", query: SAMPLE_QUERY },
    });
    expect(otherSameName.statusCode).toBe(HTTP.created);
  });
});

describe("saved screens — BR-83 limit and concurrency", () => {
  it("allows 20 saved screens and rejects the 21st with 409 SCREEN_LIMIT_REACHED", async () => {
    const cookie = await createUserCookie("limit-owner", true);

    for (let index = 1; index <= SAVED_SCREENS_MAX; index += 1) {
      await createSavedScreenViaApi(cookie, `Screen ${String(index)}`);
    }

    const twentyFirst = await call("POST", SAVED_PATH, {
      cookie,
      body: { name: "Screen 21", query: SAMPLE_QUERY },
    });
    expect(twentyFirst.statusCode).toBe(HTTP.conflict);
    expect(twentyFirst.json()).toMatchObject({ code: "SCREEN_LIMIT_REACHED" });
  });

  it("serializes two concurrent POSTs when user already has 19 screens so only one succeeds", async () => {
    const cookie = await createUserCookie("race-owner", true);

    for (let index = 1; index <= ONE_BELOW_LIMIT; index += 1) {
      await createSavedScreenViaApi(cookie, `Pre ${String(index)}`);
    }

    const [firstResponse, secondResponse] = await Promise.all([
      call("POST", SAVED_PATH, { cookie, body: { name: "Race A", query: SAMPLE_QUERY } }),
      call("POST", SAVED_PATH, { cookie, body: { name: "Race B", query: SAMPLE_QUERY } }),
    ]);

    const statuses = [firstResponse.statusCode, secondResponse.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([HTTP.created, HTTP.conflict]);

    const rejected = firstResponse.statusCode === HTTP.conflict ? firstResponse : secondResponse;
    expect(rejected.json()).toMatchObject({ code: "SCREEN_LIMIT_REACHED" });

    const listResponse = await call("GET", SAVED_PATH, { cookie });
    expect(listResponse.json<SavedScreenList>().screens).toHaveLength(SAVED_SCREENS_MAX);
  });
});

describe("POST /screener/saved/:id/run", () => {
  it("returns the exact same response shape and rows as POST /screener/run", async () => {
    const cookie = await createUserCookie("runner-owner", true);
    const saved = await createSavedScreenViaApi(cookie, "Low PE");

    const directResponse = await call("POST", RUN_PATH, { body: SAMPLE_QUERY });
    const savedRunResponse = await call("POST", `${SAVED_PATH}/${saved.id}/run`, { cookie });

    expect(directResponse.statusCode).toBe(HTTP.ok);
    expect(savedRunResponse.statusCode).toBe(HTTP.ok);

    const directResult = directResponse.json<ScreenResult>();
    const savedResult = savedRunResponse.json<ScreenResult>();
    expect(savedResult).toEqual(directResult);
    expect(savedResult.rows.map((row) => row.symbol)).toEqual([SYMBOL.match]);
  });

  it("returns 503 SCREENER_SNAPSHOT_MISSING when snapshot is empty", async () => {
    const cookie = await createUserCookie("runner-missing", true);
    const saved = await createSavedScreenViaApi(cookie, "Missing Snapshot");

    await sql`DELETE FROM gold.screener_snapshot`.execute(db);
    const response = await call("POST", `${SAVED_PATH}/${saved.id}/run`, { cookie });
    expect(response.statusCode).toBe(HTTP.serviceUnavailable);
    expect(response.json()).toMatchObject({ code: "SCREENER_SNAPSHOT_MISSING" });
  });
});

describe("saved screens — invalid stored query (BR-83, Ruling 3)", () => {
  it("lists invalid rows with query: null and non-null invalidReason, rejects run with 422 SCREEN_QUERY_INVALID, and allows delete", async () => {
    const cookie = await createUserCookie("invalid-query-owner", true);
    const owner = await db
      .selectFrom("users")
      .select("id")
      .where("email", "=", `invalid-query-owner${EMAIL_DOMAIN}`)
      .executeTakeFirstOrThrow();

    const valid = await createSavedScreenViaApi(cookie, "Valid Screen");
    clock.advance(ADVANCE_MS);
    const broken = await db
      .insertInto("saved_screens")
      .values({
        user_id: owner.id,
        name: "Broken Screen",
        query: JSON.stringify({
          conditions: [{ field: "removed_legacy_field", op: "gt", value: 1 }],
        }),
        notify_on_change: true,
        created_at: clock.now(),
        updated_at: clock.now(),
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    const listResponse = await call("GET", SAVED_PATH, { cookie });
    expect(listResponse.statusCode).toBe(HTTP.ok);
    const listed = listResponse.json<SavedScreenList>().screens;
    expect(listed.map((item) => item.id)).toEqual([broken.id, valid.id]);

    const listedBroken = listed.find((item) => item.id === broken.id);
    expect(listedBroken).toBeDefined();
    expect(listedBroken?.query).toBeNull();
    expect(listedBroken?.invalidReason).toEqual(expect.any(String));
    expect((listedBroken?.invalidReason ?? "").length).toBeGreaterThan(0);

    const listedValid = listed.find((item) => item.id === valid.id);
    expect(listedValid?.query).not.toBeNull();
    expect(listedValid?.invalidReason).toBeNull();

    const getBroken = await call("GET", `${SAVED_PATH}/${broken.id}`, { cookie });
    expect(getBroken.statusCode).toBe(HTTP.ok);
    expect(getBroken.json<SavedScreen>().query).toBeNull();
    expect(getBroken.json<SavedScreen>().invalidReason).toEqual(expect.any(String));

    const runBroken = await call("POST", `${SAVED_PATH}/${broken.id}/run`, { cookie });
    expect(runBroken.statusCode).toBe(HTTP.unprocessableEntity);
    expect(runBroken.json()).toMatchObject({ code: "SCREEN_QUERY_INVALID" });

    const deleteBroken = await call("DELETE", `${SAVED_PATH}/${broken.id}`, { cookie });
    expect(deleteBroken.statusCode).toBe(HTTP.noContent);

    const afterDelete = await call("GET", SAVED_PATH, { cookie });
    expect(afterDelete.statusCode).toBe(HTTP.ok);
    expect(afterDelete.json<SavedScreenList>().screens.map((item) => item.id)).toEqual([valid.id]);
  });
});

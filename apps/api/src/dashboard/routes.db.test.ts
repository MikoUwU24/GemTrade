import {
  DEFAULT_DASHBOARD_LAYOUT,
  type DashboardLayout,
  type Problem,
} from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance, InjectOptions } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;

const APP_ORIGIN = "http://app.test";
const EMAIL_DOMAIN = "@dashboard-test.example";
const BASE_TIME_ISO = "2030-07-01T08:00:00.000Z";
const LAYOUT_PATH = "/dashboard/layout";
const ONE_MINUTE_MS = 60_000;

const HTTP = {
  ok: 200,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
} as const;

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
  const token = `${name}-dashboard-session-token`;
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

async function cleanUp(): Promise<void> {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
}

beforeAll(async () => {
  clock = new FakeClock(new Date(BASE_TIME_ISO));
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => clock.now(),
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
});

beforeEach(async () => {
  clock = new FakeClock(new Date(BASE_TIME_ISO));
  await cleanUp();
});

afterAll(async () => {
  await cleanUp();
  await app.close();
  redis.disconnect();
  await closeDb(db);
});

const INVALID_BOUNDARY_BODIES = [
  { widgets: [{ id: "allocation", x: 0, y: 0, w: 0, h: 4 }] },
  { widgets: [{ id: "allocation", x: 0, y: 0, w: 13, h: 4 }] },
  { widgets: [{ id: "allocation", x: 0, y: 0, w: 4, h: 0 }] },
  { widgets: [{ id: "allocation", x: 0, y: 0, w: 4, h: 13 }] },
  { widgets: [{ id: "allocation", x: 9, y: 0, w: 4, h: 4 }] },
];

describe("GET/PUT /dashboard/layout — persistence", () => {
  it("returns DEFAULT_DASHBOARD_LAYOUT on first GET before any save", async () => {
    const cookie = await createUserCookie("first-get", true);

    const response = await call("GET", LAYOUT_PATH, { cookie });
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.json<DashboardLayout>()).toEqual(DEFAULT_DASHBOARD_LAYOUT);
  });

  it("saves layout with PUT, returns it on GET, and updates cleanly on subsequent PUT", async () => {
    const cookie = await createUserCookie("save-update", true);
    const firstLayout: DashboardLayout = {
      widgets: [
        { id: "performance", x: 0, y: 0, w: 8, h: 5 },
        { id: "account_overview", x: 8, y: 0, w: 4, h: 5 },
      ],
    };

    const putFirst = await call("PUT", LAYOUT_PATH, { cookie, body: firstLayout });
    expect(putFirst.statusCode).toBe(HTTP.ok);
    expect(putFirst.json<DashboardLayout>()).toEqual(firstLayout);

    const getFirst = await call("GET", LAYOUT_PATH, { cookie });
    expect(getFirst.statusCode).toBe(HTTP.ok);
    expect(getFirst.json<DashboardLayout>()).toEqual(firstLayout);

    clock.advance(ONE_MINUTE_MS);
    const secondLayout: DashboardLayout = {
      widgets: [{ id: "market_indices", x: 0, y: 0, w: 12, h: 3 }],
    };

    const putSecond = await call("PUT", LAYOUT_PATH, { cookie, body: secondLayout });
    expect(putSecond.statusCode).toBe(HTTP.ok);
    expect(putSecond.json<DashboardLayout>()).toEqual(secondLayout);

    const getSecond = await call("GET", LAYOUT_PATH, { cookie });
    expect(getSecond.statusCode).toBe(HTTP.ok);
    expect(getSecond.json<DashboardLayout>()).toEqual(secondLayout);

    const row = await db
      .selectFrom("user_settings")
      .innerJoin("users", "users.id", "user_settings.user_id")
      .select("user_settings.updated_at")
      .where("users.email", "=", `save-update${EMAIL_DOMAIN}`)
      .executeTakeFirstOrThrow();
    expect(row.updated_at.toISOString()).toBe(clock.now().toISOString());
  });
});

describe("GET/PUT /dashboard/layout — validation", () => {
  it("returns 400 when a widget id is unknown", async () => {
    const cookie = await createUserCookie("unknown-id", true);

    const response = await call("PUT", LAYOUT_PATH, {
      cookie,
      body: { widgets: [{ id: "not_a_real_widget", x: 0, y: 0, w: 4, h: 4 }] },
    });
    expect(response.statusCode).toBe(HTTP.badRequest);
    expect(response.json<Problem>().code).toBe("VALIDATION_FAILED");
  });

  it("returns 400 when widget ids are duplicated", async () => {
    const cookie = await createUserCookie("dup-id", true);

    const response = await call("PUT", LAYOUT_PATH, {
      cookie,
      body: {
        widgets: [
          { id: "watchlist_mini", x: 0, y: 0, w: 6, h: 4 },
          { id: "watchlist_mini", x: 6, y: 0, w: 6, h: 4 },
        ],
      },
    });
    expect(response.statusCode).toBe(HTTP.badRequest);
    expect(response.json<Problem>().code).toBe("VALIDATION_FAILED");
  });

  it("returns 400 when width or height is out of bounds (w=0, w=13, h=0, h=13, x+w>12)", async () => {
    const cookie = await createUserCookie("bounds", true);

    for (const body of INVALID_BOUNDARY_BODIES) {
      const response = await call("PUT", LAYOUT_PATH, { cookie, body });
      expect(response.statusCode).toBe(HTTP.badRequest);
    }
  });
});

describe("GET/PUT /dashboard/layout — auth and user isolation", () => {
  it("returns 401 for unauthenticated requests and 403 for unverified users", async () => {
    const unverifiedCookie = await createUserCookie("unverified", false);

    expect((await call("GET", LAYOUT_PATH)).statusCode).toBe(HTTP.unauthorized);
    expect(
      (await call("PUT", LAYOUT_PATH, { body: DEFAULT_DASHBOARD_LAYOUT })).statusCode,
    ).toBe(HTTP.unauthorized);

    expect((await call("GET", LAYOUT_PATH, { cookie: unverifiedCookie })).statusCode).toBe(
      HTTP.forbidden,
    );
    expect(
      (await call("PUT", LAYOUT_PATH, { cookie: unverifiedCookie, body: DEFAULT_DASHBOARD_LAYOUT }))
        .statusCode,
    ).toBe(HTTP.forbidden);
  });

  it("isolates layouts between users", async () => {
    const cookieA = await createUserCookie("user-a", true);
    const cookieB = await createUserCookie("user-b", true);

    const layoutA: DashboardLayout = {
      widgets: [{ id: "top_movers", x: 0, y: 0, w: 6, h: 4 }],
    };
    const layoutB: DashboardLayout = {
      widgets: [{ id: "screen_watch", x: 0, y: 0, w: 12, h: 6 }],
    };

    expect((await call("PUT", LAYOUT_PATH, { cookie: cookieA, body: layoutA })).statusCode).toBe(
      HTTP.ok,
    );
    expect((await call("GET", LAYOUT_PATH, { cookie: cookieB })).json<DashboardLayout>()).toEqual(
      DEFAULT_DASHBOARD_LAYOUT,
    );

    expect((await call("PUT", LAYOUT_PATH, { cookie: cookieB, body: layoutB })).statusCode).toBe(
      HTTP.ok,
    );
    expect((await call("GET", LAYOUT_PATH, { cookie: cookieA })).json<DashboardLayout>()).toEqual(
      layoutA,
    );
    expect((await call("GET", LAYOUT_PATH, { cookie: cookieB })).json<DashboardLayout>()).toEqual(
      layoutB,
    );
  });
});

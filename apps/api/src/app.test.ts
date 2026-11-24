import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";
import { describe, expect, it } from "vitest";

import { guestOnlyAppDeps } from "./auth/test-support.js";
import { buildApp } from "./app.js";

const PAYLOAD_TOO_LARGE = 413;
const NOT_FOUND = 404;

// These routes never reach the database, so an empty stand-in is enough.
const unusedDatabase = {} as Kysely<DB>;

describe("buildApp problem responses", () => {
  it("answers an unknown route with a 404 NOT_FOUND problem", async () => {
    const app = buildApp(guestOnlyAppDeps(unusedDatabase));

    const response = await app.inject({ method: "GET", url: "/api/v1/nope" });

    expect(response.statusCode).toBe(NOT_FOUND);
    expect(response.headers["content-type"]).toContain("application/problem+json");
    expect(response.json()).toMatchObject({
      type: "about:blank",
      title: "Not Found",
      status: NOT_FOUND,
      code: "NOT_FOUND",
    });
    expect(response.json().detail).toContain("/api/v1/nope");
  });

  it("keeps a Fastify client error's 4xx status instead of answering 500", async () => {
    const app = buildApp(guestOnlyAppDeps(unusedDatabase));
    app.get("/too-large", async () => {
      throw Object.assign(new Error("Request body is too large"), {
        statusCode: PAYLOAD_TOO_LARGE,
      });
    });

    const response = await app.inject({ method: "GET", url: "/too-large" });

    expect(response.statusCode).toBe(PAYLOAD_TOO_LARGE);
    expect(response.headers["content-type"]).toContain("application/problem+json");
    expect(response.json()).toMatchObject({
      title: "Payload Too Large",
      status: PAYLOAD_TOO_LARGE,
      code: "VALIDATION_FAILED",
      detail: "Request body is too large",
    });
  });
});

import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { PROBLEM_CONTENT_TYPE, toProblem } from "../problem.js";
import { isOriginAllowed, registerOriginGuard } from "./origin-guard.js";

const APP_ORIGIN = "http://localhost:5173";
const HTTP = { ok: 200, forbidden: 403 } as const;

function buildProbeApp() {
  const app = Fastify();
  app.setErrorHandler(async (error, _request, reply) => {
    const problem = toProblem(error);
    return reply.code(problem.status).type(PROBLEM_CONTENT_TYPE).send(problem);
  });
  registerOriginGuard(app, APP_ORIGIN);
  app.get("/probe", async () => ({ ok: true }));
  app.post("/probe", async () => ({ ok: true }));
  return app;
}

describe("isOriginAllowed", () => {
  it("lets safe methods through whatever the Origin", () => {
    expect(isOriginAllowed({ method: "GET", origin: undefined }, APP_ORIGIN)).toBe(true);
    expect(isOriginAllowed({ method: "HEAD", origin: "http://evil.test" }, APP_ORIGIN)).toBe(true);
  });

  it("requires the exact app origin on unsafe methods", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(isOriginAllowed({ method, origin: APP_ORIGIN }, APP_ORIGIN)).toBe(true);
      expect(isOriginAllowed({ method, origin: "http://evil.test" }, APP_ORIGIN)).toBe(false);
      expect(isOriginAllowed({ method, origin: undefined }, APP_ORIGIN)).toBe(false);
      expect(isOriginAllowed({ method, origin: `${APP_ORIGIN}.evil.test` }, APP_ORIGIN)).toBe(false);
    }
  });
});

describe("registerOriginGuard", () => {
  it("answers a cross-origin POST with 403 ORIGIN_MISMATCH", async () => {
    const response = await buildProbeApp().inject({
      method: "POST",
      url: "/probe",
      headers: { origin: "http://evil.test" },
    });
    expect(response.statusCode).toBe(HTTP.forbidden);
    expect(response.headers["content-type"]).toContain(PROBLEM_CONTENT_TYPE);
    expect(response.json()).toMatchObject({ status: HTTP.forbidden, code: "ORIGIN_MISMATCH" });
  });

  it("rejects a POST without an Origin header", async () => {
    const response = await buildProbeApp().inject({ method: "POST", url: "/probe" });
    expect(response.json()).toMatchObject({ code: "ORIGIN_MISMATCH" });
  });

  it("passes same-origin POSTs and plain GETs", async () => {
    const app = buildProbeApp();
    const post = await app.inject({ method: "POST", url: "/probe", headers: { origin: APP_ORIGIN } });
    const get = await app.inject({ method: "GET", url: "/probe" });
    expect(post.statusCode).toBe(HTTP.ok);
    expect(get.statusCode).toBe(HTTP.ok);
  });
});

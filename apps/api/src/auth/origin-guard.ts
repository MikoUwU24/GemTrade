import type { FastifyInstance } from "fastify";

import { ProblemError } from "../problem.js";

const FORBIDDEN = 403;
const STATE_CHANGING_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * CSRF defence for cookie auth: browsers always send Origin on non-GET fetches, so a
 * state-changing request without our exact origin is either cross-site or not a browser.
 */
export function isOriginAllowed(
  request: { readonly method: string; readonly origin: string | undefined },
  appOrigin: string,
): boolean {
  if (!STATE_CHANGING_METHODS.has(request.method)) return true;
  return request.origin === appOrigin;
}

export function registerOriginGuard(app: FastifyInstance, appOrigin: string): void {
  app.addHook("onRequest", async (request) => {
    if (isOriginAllowed({ method: request.method, origin: request.headers.origin }, appOrigin)) return;
    throw new ProblemError(
      FORBIDDEN,
      "ORIGIN_MISMATCH",
      `State-changing requests must come from ${appOrigin}; send them from the GemTrade web app.`,
    );
  });
}

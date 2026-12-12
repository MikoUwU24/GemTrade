import { describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient } from "./client";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_BAD_GATEWAY = 502;
const HTTP_TOO_MANY_REQUESTS = 429;

const jsonResponse = (body: unknown, status = HTTP_OK, contentType = "application/json") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": contentType } });

describe("createApiClient requests", () => {
  it("getBars calls the bars URL and returns the parsed response", async () => {
    const payload = {
      symbol: "FPT",
      priceScale: 0,
      timeframe: "1W",
      bars: [{ time: "2026-01-05", open: 1, high: 2, low: 1, close: 2, volume: 10 }],
    };
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(payload));
    const client = createApiClient(fetchImpl);

    const result = await client.getBars({ symbol: "FPT", tf: "1W", limit: 1000 });

    expect(fetchImpl).toHaveBeenCalledWith("/api/v1/bars?symbol=FPT&tf=1W&limit=1000", { credentials: "same-origin" });
    expect(result).toEqual(payload);
  });

  it("searchInstruments calls the instruments URL with baseUrl", async () => {
    const payload = { instruments: [] };
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(payload));
    const client = createApiClient(fetchImpl, "http://x");

    await client.searchInstruments({ q: "FP", limit: 10 });

    expect(fetchImpl).toHaveBeenCalledWith("http://x/api/v1/instruments?q=FP&limit=10", { credentials: "same-origin" });
  });

});

describe("createApiClient failures", () => {
  it("throws ApiError from a problem+json body", async () => {
    const problem = {
      type: "about:blank",
      title: "Not Found",
      status: HTTP_NOT_FOUND,
      detail: "No instrument XYZ",
      code: "INSTRUMENT_NOT_FOUND",
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse(problem, HTTP_NOT_FOUND, "application/problem+json"));
    const client = createApiClient(fetchImpl);

    const failure = await client.getBars({ symbol: "XYZ", tf: "1D", limit: 1000 }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({
      status: HTTP_NOT_FOUND,
      code: "INSTRUMENT_NOT_FOUND",
      detail: "No instrument XYZ",
    });
  });

  it("throws ApiError with INTERNAL when an error body is not a problem", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("oops", { status: HTTP_BAD_GATEWAY }));
    const client = createApiClient(fetchImpl);

    await expect(client.getBars({ symbol: "FPT", tf: "1D", limit: 1 })).rejects.toMatchObject({
      status: HTTP_BAD_GATEWAY,
      code: "INTERNAL",
    });
  });

  it("rejects a response missing required fields instead of returning bad data", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ symbol: "FPT", bars: [] }));
    const client = createApiClient(fetchImpl);

    await expect(client.getBars({ symbol: "FPT", tf: "1D", limit: 1 })).rejects.toThrow();
  });
});

describe("createApiClient send", () => {
  it("sends a JSON body with same-origin credentials and custom headers", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const client = createApiClient(fetchImpl);

    const result = await client.send("PUT", "/watchlists/1", { body: { symbols: ["FPT"] }, headers: { "If-Match": "3" } });

    expect(fetchImpl).toHaveBeenCalledWith("/api/v1/watchlists/1", {
      credentials: "same-origin",
      method: "PUT",
      headers: { "content-type": "application/json", "If-Match": "3" },
      body: JSON.stringify({ symbols: ["FPT"] }),
    });
    expect(result).toEqual({ ok: true });
  });

  it("sends a binary body as-is with its own MIME type (blog image upload)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ id: "x", url: "/u" }));
    const client = createApiClient(fetchImpl);
    const image = new Blob(["png-bytes"], { type: "image/png" });

    await client.send("POST", "/admin/blog/images", { rawBody: image });

    expect(fetchImpl).toHaveBeenCalledWith("/api/v1/admin/blog/images", {
      credentials: "same-origin",
      method: "POST",
      headers: { "content-type": "image/png" },
      body: image,
    });
  });

  it("resolves to undefined on 204 and omits content-type without a body", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const client = createApiClient(fetchImpl);

    await expect(client.send("POST", "/auth/logout")).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/v1/auth/logout",
      expect.objectContaining({ headers: {}, body: undefined }),
    );
  });

  it("throws ApiError carrying the problem code on failure", async () => {
    const problem = { type: "about:blank", title: "Locked", status: HTTP_TOO_MANY_REQUESTS, code: "LOGIN_LOCKED" };
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(problem, HTTP_TOO_MANY_REQUESTS, "application/problem+json"));
    const client = createApiClient(fetchImpl);

    await expect(client.send("POST", "/auth/login", { body: {} })).rejects.toMatchObject({ code: "LOGIN_LOCKED" });
  });
});

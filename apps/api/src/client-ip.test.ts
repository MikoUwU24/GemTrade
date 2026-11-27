import { describe, expect, it } from "vitest";

import { clientIpOf } from "./client-ip.js";
import { parseTrustProxy } from "./config.js";

const PEER_IP = "127.0.0.1";
const CLIENT_IP = "203.0.113.9";

describe("parseTrustProxy", () => {
  it("defaults to off and accepts true or an address list", () => {
    expect(parseTrustProxy("")).toBe(false);
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("0")).toBe(false);
    expect(parseTrustProxy("TRUE")).toBe(true);
    expect(parseTrustProxy(" 10.0.0.0/8,127.0.0.1 ")).toBe("10.0.0.0/8,127.0.0.1");
  });
});

describe("clientIpOf", () => {
  const request = { ip: PEER_IP, headers: { "cf-connecting-ip": CLIENT_IP } };

  it("ignores CF-Connecting-IP when the proxy is not trusted", () => {
    expect(clientIpOf(request, false)).toBe(PEER_IP);
  });

  it("prefers CF-Connecting-IP when the proxy is trusted", () => {
    expect(clientIpOf(request, true)).toBe(CLIENT_IP);
    expect(clientIpOf(request, "127.0.0.1")).toBe(CLIENT_IP);
  });

  it("falls back to request.ip without the header", () => {
    expect(clientIpOf({ ip: CLIENT_IP, headers: {} }, true)).toBe(CLIENT_IP);
  });
});

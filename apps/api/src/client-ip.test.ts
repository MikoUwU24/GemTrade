import { describe, expect, it } from "vitest";

import { createClientIpResolver } from "./client-ip.js";
import { parseTrustProxy } from "./config.js";

const PROXY_IP = "10.0.0.5";
const OUTSIDER_IP = "198.51.100.7";
const CLIENT_IP = "203.0.113.9";
const SPOOFED_IP = "192.0.2.66";

describe("parseTrustProxy (R-1)", () => {
  it("defaults to off and accepts an address list", () => {
    expect(parseTrustProxy("")).toBe(false);
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("0")).toBe(false);
    expect(parseTrustProxy(" 10.0.0.0/8,127.0.0.1 ")).toBe("10.0.0.0/8,127.0.0.1");
  });

  it("refuses bare true and malformed entries with a message naming the fix", () => {
    expect(() => parseTrustProxy("TRUE")).toThrow(/list the proxy addresses/);
    expect(() => parseTrustProxy("10.0.0.0/8,not-an-ip")).toThrow(/TRUST_PROXY must be false or comma-separated/);
  });
});

describe("createClientIpResolver (R-1)", () => {
  const resolve = createClientIpResolver(PROXY_IP);

  it("ignores a spoofed CF-Connecting-IP from a peer that is not a listed proxy", () => {
    const request = { ip: OUTSIDER_IP, socket: { remoteAddress: OUTSIDER_IP }, headers: { "cf-connecting-ip": SPOOFED_IP } };
    expect(resolve(request)).toBe(OUTSIDER_IP);
  });

  it("prefers CF-Connecting-IP when the direct peer is a listed proxy", () => {
    const request = { ip: CLIENT_IP, socket: { remoteAddress: PROXY_IP }, headers: { "cf-connecting-ip": CLIENT_IP } };
    expect(resolve(request)).toBe(CLIENT_IP);
  });

  it("matches an IPv4-mapped IPv6 peer against an IPv4 entry", () => {
    const request = { ip: CLIENT_IP, socket: { remoteAddress: `::ffff:${PROXY_IP}` }, headers: { "cf-connecting-ip": CLIENT_IP } };
    expect(resolve(request)).toBe(CLIENT_IP);
  });

  it("falls back to Fastify's request.ip without the header, and ignores headers entirely when off", () => {
    expect(resolve({ ip: CLIENT_IP, socket: { remoteAddress: PROXY_IP }, headers: {} })).toBe(CLIENT_IP);
    const off = createClientIpResolver(false);
    expect(off({ ip: OUTSIDER_IP, socket: { remoteAddress: OUTSIDER_IP }, headers: { "cf-connecting-ip": SPOOFED_IP } })).toBe(OUTSIDER_IP);
  });
});

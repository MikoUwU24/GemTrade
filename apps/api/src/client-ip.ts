import { isIP } from "node:net";

import { compile } from "@fastify/proxy-addr";

/** `false`, or a comma-separated list of trusted proxy IPs/CIDRs (Fastify `trustProxy`). */
export type TrustProxySetting = false | string;

const CF_CONNECTING_IP_HEADER = "cf-connecting-ip";
const MAX_IP_LENGTH = 64;

export interface ClientIpSource {
  /** Fastify's `request.ip`: X-Forwarded-For is only walked through peers in TRUST_PROXY. */
  readonly ip: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly socket: { readonly remoteAddress?: string | undefined };
}

export type ClientIpResolver = (request: ClientIpSource) => string;

/** Splits and validates a TRUST_PROXY list; throws with the bad entry named. */
export function compileTrustList(list: string): (address: string, hop: number) => boolean {
  return compile(list.split(",").map((entry) => entry.trim()));
}

function readCfConnectingIp(headers: ClientIpSource["headers"]): string | undefined {
  const header = headers[CF_CONNECTING_IP_HEADER];
  const candidate = (Array.isArray(header) ? header[0] : header)?.trim();
  if (candidate === undefined || candidate === "" || candidate.length > MAX_IP_LENGTH) return undefined;
  if (isIP(candidate) === 0) return undefined;
  return candidate;
}

/**
 * Real client IP for per-IP limits (WS guest cap, login lockout). Headers are believed only when the
 * direct socket peer is a listed proxy: then `CF-Connecting-IP` (set by Cloudflare itself) wins, else
 * Fastify's X-Forwarded-For walk. From any other peer the socket address is used, whatever it sends.
 */
export function createClientIpResolver(trustProxy: TrustProxySetting): ClientIpResolver {
  if (trustProxy === false) return (request) => request.ip;
  const isTrustedPeer = compileTrustList(trustProxy);
  return (request) => {
    const peer = request.socket.remoteAddress;
    if (peer === undefined || !isTrustedPeer(peer, 0)) return request.ip;
    return readCfConnectingIp(request.headers) ?? request.ip;
  };
}

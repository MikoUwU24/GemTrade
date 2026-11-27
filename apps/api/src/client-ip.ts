import type { TrustProxySetting } from "./config.js";

const CF_CONNECTING_IP_HEADER = "cf-connecting-ip";
const MAX_IP_LENGTH = 64;

export interface ClientIpSource {
  /** Fastify's `request.ip`: the socket peer, or the X-Forwarded-For client when the proxy is trusted. */
  readonly ip: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

/**
 * Real client IP for per-IP limits. Cloudflare appends to a client-supplied X-Forwarded-For, so behind
 * a trusted proxy chain `CF-Connecting-IP` (set by Cloudflare itself) is the only unspoofable value.
 * Headers are ignored entirely while TRUST_PROXY is off.
 */
export function clientIpOf(request: ClientIpSource, trustProxy: TrustProxySetting): string {
  if (trustProxy === false) return request.ip;
  const header = request.headers[CF_CONNECTING_IP_HEADER];
  const candidate = (Array.isArray(header) ? header[0] : header)?.trim();
  if (candidate === undefined || candidate === "" || candidate.length > MAX_IP_LENGTH) return request.ip;
  return candidate;
}

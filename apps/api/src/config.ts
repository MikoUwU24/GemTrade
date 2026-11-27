import { z } from "zod";

const DEFAULT_PORT = 3001;
const MAX_PORT = 65_535;

/** Fastify `trustProxy`: `false`, `true`, or a comma-separated list of trusted proxy IPs/CIDRs. */
export type TrustProxySetting = boolean | string;

export function parseTrustProxy(raw: string): TrustProxySetting {
  const value = raw.trim().toLowerCase();
  if (value === "" || value === "false" || value === "0") return false;
  if (value === "true") return true;
  return raw.trim();
}

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required, e.g. postgres://user:pass@host:5433/gemtrade"),
  API_PORT: z.coerce.number().int().min(1).max(MAX_PORT).default(DEFAULT_PORT),
  NODE_ENV: z.string().default("development"),
  VALKEY_URL: z.url().default("redis://localhost:6380/0"),
  // Exact scheme://host[:port] the browser sends as Origin; normalised so a trailing slash still matches.
  APP_ORIGIN: z.url().default("http://localhost:5173").transform((url) => new URL(url).origin),
  SMTP_URL: z.url().default("smtp://localhost:1025"),
  MAIL_FROM: z.string().min(1).default("GemTrade <no-reply@gemtrade.local>"),
  // Off by default: only enable when the API is reachable solely through the proxy chain
  // (Vite dev proxy, Caddy, Cloudflare), otherwise clients can spoof their IP via headers.
  TRUST_PROXY: z.string().default("false").transform(parseTrustProxy),
  // Default refuses WS upgrades without Origin; "true" admits cookie-less non-browser clients.
  WS_ALLOW_MISSING_ORIGIN: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
});

export interface ApiConfig {
  readonly databaseUrl: string;
  readonly port: number;
  readonly production: boolean;
  readonly valkeyUrl: string;
  readonly appOrigin: string;
  readonly smtpUrl: string;
  readonly mailFrom: string;
  readonly trustProxy: TrustProxySetting;
  readonly wsAllowMissingOrigin: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid API environment: ${z.prettifyError(parsed.error)}`, {
      cause: parsed.error,
    });
  }
  const values = parsed.data;
  return {
    databaseUrl: values.DATABASE_URL,
    port: values.API_PORT,
    production: values.NODE_ENV === "production",
    valkeyUrl: values.VALKEY_URL,
    appOrigin: values.APP_ORIGIN,
    smtpUrl: values.SMTP_URL,
    mailFrom: values.MAIL_FROM,
    trustProxy: values.TRUST_PROXY,
    wsAllowMissingOrigin: values.WS_ALLOW_MISSING_ORIGIN,
  };
}

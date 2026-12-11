import { z } from "zod";

import { compileTrustList, type TrustProxySetting } from "./client-ip.js";

const DEFAULT_PORT = 3001;
const DEFAULT_METRICS_HOST = "127.0.0.1";
const DEFAULT_METRICS_PORT = 9464;
const MAX_PORT = 65_535;
const NOTIFY_LINK_SECRET_MIN_LENGTH = 32;

/** Throws with an operator-facing message on `true` or a malformed address. */
export function parseTrustProxy(raw: string): TrustProxySetting {
  const value = raw.trim();
  const lowered = value.toLowerCase();
  if (lowered === "" || lowered === "false" || lowered === "0") return false;
  if (lowered === "true") {
    throw new Error(
      "TRUST_PROXY=true would let any client set its IP via X-Forwarded-For; list the proxy addresses instead, e.g. TRUST_PROXY=127.0.0.1,10.0.0.0/8",
    );
  }
  try {
    compileTrustList(value);
  } catch (error) {
    throw new Error(`TRUST_PROXY must be false or comma-separated IPs/CIDRs, got "${value}"`, { cause: error });
  }
  return value;
}

function trustProxyFromEnvironment(raw: string, context: z.RefinementCtx): TrustProxySetting {
  try {
    return parseTrustProxy(raw);
  } catch (error) {
    context.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error) });
    return z.NEVER;
  }
}

function parseOptionalBotUsername(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim().replace(/^@/, "");
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseOptionalNonEmpty(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required, e.g. postgres://user:pass@host:5433/gemtrade"),
  API_PORT: z.coerce.number().int().min(1).max(MAX_PORT).default(DEFAULT_PORT),
  METRICS_HOST: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().min(1).default(DEFAULT_METRICS_HOST),
  ),
  METRICS_PORT: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.coerce.number().int().min(1).max(MAX_PORT).default(DEFAULT_METRICS_PORT),
  ),
  NODE_ENV: z.string().default("development"),
  VALKEY_URL: z.url().default("redis://localhost:6380/0"),
  // Exact scheme://host[:port] the browser sends as Origin; normalised so a trailing slash still matches.
  APP_ORIGIN: z.url().default("http://localhost:5173").transform((url) => new URL(url).origin),
  SMTP_URL: z.url().default("smtp://127.0.0.1:1025"),
  // Built web index.html; when set, GET /page/{home,news,market} serves it with SEO head tags (BR-159).
  WEB_INDEX_HTML: z.string().min(1).optional(),
  MAIL_FROM: z.string().min(1).default("GemTrade <no-reply@gemtrade.local>"),
  // Off by default. A list of proxy peers whose forwarding headers are believed; `true` is refused.
  TRUST_PROXY: z.string().default("false").transform(trustProxyFromEnvironment),
  // Default refuses WS upgrades without Origin; "true" admits cookie-less non-browser clients.
  WS_ALLOW_MISSING_ORIGIN: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  MARKET_CLOCK: z.enum(["live", "replay"], {
    error: "MARKET_CLOCK must be one of: live, replay",
  }).default("live"),
  NOTIFY_LINK_SECRET: z
    .string({
      error: "NOTIFY_LINK_SECRET is required and must be at least 32 characters.",
    })
    .min(
      NOTIFY_LINK_SECRET_MIN_LENGTH,
      "NOTIFY_LINK_SECRET is required and must be at least 32 characters.",
    ),
  TELEGRAM_BOT_USERNAME: z.string().optional().transform(parseOptionalBotUsername),
  VAPID_PUBLIC_KEY: z.string().optional().transform(parseOptionalNonEmpty),
  VAPID_PRIVATE_KEY: z.string().optional().transform(parseOptionalNonEmpty),
  VAPID_SUBJECT: z.string().optional().transform(parseOptionalNonEmpty),
});

function resolveVapidPublicKey(values: z.infer<typeof envSchema>): string | undefined {
  const entries = [
    ["VAPID_PUBLIC_KEY", values.VAPID_PUBLIC_KEY],
    ["VAPID_PRIVATE_KEY", values.VAPID_PRIVATE_KEY],
    ["VAPID_SUBJECT", values.VAPID_SUBJECT],
  ] as const;
  const missing = entries.filter(([, value]) => value === undefined).map(([name]) => name);
  if (missing.length === entries.length) return undefined;
  if (missing.length > 0) {
    throw new Error(
      `Incomplete VAPID configuration: set all of VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT or leave all unset (missing: ${missing.join(", ")})`,
    );
  }
  return values.VAPID_PUBLIC_KEY;
}

export interface ApiConfig {
  readonly databaseUrl: string;
  readonly port: number;
  readonly metricsHost: string;
  readonly metricsPort: number;
  readonly production: boolean;
  readonly valkeyUrl: string;
  readonly appOrigin: string;
  readonly smtpUrl: string;
  readonly mailFrom: string;
  readonly trustProxy: TrustProxySetting;
  readonly wsAllowMissingOrigin: boolean;
  readonly marketClock: "live" | "replay";
  readonly notifyLinkSecret: string;
  readonly telegramBotUsername?: string;
  readonly vapidPublicKey?: string;
  readonly webIndexHtmlPath?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid API environment: ${z.prettifyError(parsed.error)}`, {
      cause: parsed.error,
    });
  }
  const values = parsed.data;
  const vapidPublicKey = resolveVapidPublicKey(values);
  return {
    databaseUrl: values.DATABASE_URL,
    port: values.API_PORT,
    metricsHost: values.METRICS_HOST,
    metricsPort: values.METRICS_PORT,
    production: values.NODE_ENV === "production",
    valkeyUrl: values.VALKEY_URL,
    appOrigin: values.APP_ORIGIN,
    smtpUrl: values.SMTP_URL,
    mailFrom: values.MAIL_FROM,
    trustProxy: values.TRUST_PROXY,
    wsAllowMissingOrigin: values.WS_ALLOW_MISSING_ORIGIN,
    marketClock: values.MARKET_CLOCK,
    notifyLinkSecret: values.NOTIFY_LINK_SECRET,
    ...(values.TELEGRAM_BOT_USERNAME === undefined
      ? {}
      : { telegramBotUsername: values.TELEGRAM_BOT_USERNAME }),
    ...(vapidPublicKey === undefined ? {} : { vapidPublicKey }),
    ...(values.WEB_INDEX_HTML === undefined ? {} : { webIndexHtmlPath: values.WEB_INDEX_HTML }),
  };
}

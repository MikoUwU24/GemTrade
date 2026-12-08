import { z } from "zod";

const ALLOWED_ROLES = ["matcher", "eod", "notifier"] as const;
const DEFAULT_JOBS_HOST = "127.0.0.1";
const DEFAULT_JOBS_PORT = 8091;
const DEFAULT_METRICS_HOST = "127.0.0.1";
const DEFAULT_METRICS_PORT = 9465;
const MAX_PORT = 65_535;
const DEFAULT_NOTIFIER_POLL_MS = 2_000;
const MIN_SECRET_LENGTH = 32;

type WorkerRole = (typeof ALLOWED_ROLES)[number];

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  VALKEY_URL: z.url().default("redis://localhost:6380/0"),
  MARKET_CLOCK: z.enum(["live", "replay"], {
    error: "MARKET_CLOCK must be one of: live, replay",
  }).default("live"),
  WORKER_ROLES: z.string().default("matcher"),
  WORKER_CONSUMER: z.string().min(1).default("matcher-1"),
  INTERNAL_JOBS_HOST: z.string().min(1).default(DEFAULT_JOBS_HOST),
  INTERNAL_JOBS_PORT: z.coerce.number().int().positive().default(DEFAULT_JOBS_PORT),
  METRICS_HOST: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().min(1).default(DEFAULT_METRICS_HOST),
  ),
  METRICS_PORT: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.coerce.number().int().min(1).max(MAX_PORT).default(DEFAULT_METRICS_PORT),
  ),
  INTERNAL_JOBS_TOKEN: z.string().optional(),
  NOTIFIER_POLL_MS: z.coerce.number().int().positive().default(DEFAULT_NOTIFIER_POLL_MS),
  SMTP_URL: z.url().default("smtp://127.0.0.1:1025"),
  MAIL_FROM: z.string().min(1).default("GemTrade <no-reply@gemtrade.local>"),
  APP_ORIGIN: z.url().default("http://localhost:5173").transform((url) => new URL(url).origin),
  NOTIFY_LINK_SECRET: z.string().optional(),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
});

interface WorkerJobsConfig {
  readonly host: string;
  readonly port: number;
  readonly token: string;
}

interface WorkerVapidConfig {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly subject: string;
}

interface WorkerNotifierConfig {
  readonly pollMs: number;
  readonly smtpUrl: string;
  readonly mailFrom: string;
  readonly appOrigin: string;
  readonly notifyLinkSecret: string;
  readonly telegramBotToken?: string;
  readonly vapid?: WorkerVapidConfig;
}

export interface WorkerConfig {
  readonly databaseUrl: string;
  readonly valkeyUrl: string;
  readonly marketClock: "live" | "replay";
  readonly roles: readonly WorkerRole[];
  readonly consumer: string;
  readonly jobs: WorkerJobsConfig | null;
  readonly notifier: WorkerNotifierConfig | null;
  readonly metricsHost: string;
  readonly metricsPort: number;
}

function parseRoles(raw: string): readonly WorkerRole[] {
  const roles = raw
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);
  if (roles.length === 0) {
    throw new Error(`WORKER_ROLES must include at least one role from: ${ALLOWED_ROLES.join(", ")}`);
  }
  for (const role of roles) {
    if (!ALLOWED_ROLES.includes(role as WorkerRole)) {
      throw new Error(`Unknown worker role "${role}"; allowed roles: ${ALLOWED_ROLES.join(", ")}`);
    }
  }
  return roles as readonly WorkerRole[];
}

function parseVapidConfig(values: z.infer<typeof envSchema>): WorkerVapidConfig | undefined {
  const publicKey = values.VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = values.VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject = values.VAPID_SUBJECT?.trim() ?? "";
  const entries = [
    ["VAPID_PUBLIC_KEY", publicKey],
    ["VAPID_PRIVATE_KEY", privateKey],
    ["VAPID_SUBJECT", subject],
  ] as const;
  const missing = entries.filter(([, value]) => value.length === 0).map(([name]) => name);
  if (missing.length === entries.length) return undefined;
  if (missing.length > 0) {
    throw new Error(
      `Incomplete VAPID configuration: set all of VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT or leave all unset (missing: ${missing.join(", ")})`,
    );
  }
  return { publicKey, privateKey, subject };
}

function buildNotifierConfig(values: z.infer<typeof envSchema>): WorkerNotifierConfig {
  const secret = values.NOTIFY_LINK_SECRET;
  if (secret === undefined || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `NOTIFY_LINK_SECRET must be set (at least ${String(MIN_SECRET_LENGTH)} characters) when notifier role is enabled`,
    );
  }
  const telegramBotToken = values.TELEGRAM_BOT_TOKEN?.trim();
  const vapid = parseVapidConfig(values);
  return {
    pollMs: values.NOTIFIER_POLL_MS,
    smtpUrl: values.SMTP_URL,
    mailFrom: values.MAIL_FROM,
    appOrigin: values.APP_ORIGIN,
    notifyLinkSecret: secret,
    ...(telegramBotToken !== undefined && telegramBotToken.length > 0 ? { telegramBotToken } : {}),
    ...(vapid === undefined ? {} : { vapid }),
  };
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid worker environment: ${z.prettifyError(parsed.error)}`, {
      cause: parsed.error,
    });
  }
  const values = parsed.data;
  const roles = parseRoles(values.WORKER_ROLES);
  let jobs: WorkerJobsConfig | null = null;
  if (roles.includes("eod")) {
    const token = values.INTERNAL_JOBS_TOKEN;
    if (token === undefined || token.length < MIN_SECRET_LENGTH) {
      throw new Error(
        `INTERNAL_JOBS_TOKEN must be set (at least ${String(MIN_SECRET_LENGTH)} characters) when eod role is enabled`,
      );
    }
    jobs = { host: values.INTERNAL_JOBS_HOST, port: values.INTERNAL_JOBS_PORT, token };
  }
  const notifier = roles.includes("notifier") ? buildNotifierConfig(values) : null;
  return {
    databaseUrl: values.DATABASE_URL,
    valkeyUrl: values.VALKEY_URL,
    marketClock: values.MARKET_CLOCK,
    roles,
    consumer: values.WORKER_CONSUMER,
    jobs,
    notifier,
    metricsHost: values.METRICS_HOST,
    metricsPort: values.METRICS_PORT,
  };
}

import { z } from "zod";

const ALLOWED_ROLES = ["matcher", "eod", "notifier"] as const;
const DEFAULT_JOBS_HOST = "127.0.0.1";
const DEFAULT_JOBS_PORT = 8091;
const DEFAULT_NOTIFIER_POLL_MS = 2_000;
const MIN_JOBS_TOKEN_LENGTH = 32;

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
  INTERNAL_JOBS_TOKEN: z.string().optional(),
  NOTIFIER_POLL_MS: z.coerce.number().int().positive().default(DEFAULT_NOTIFIER_POLL_MS),
});

interface WorkerJobsConfig {
  readonly host: string;
  readonly port: number;
  readonly token: string;
}

export interface WorkerConfig {
  readonly databaseUrl: string;
  readonly valkeyUrl: string;
  readonly marketClock: "live" | "replay";
  readonly roles: readonly WorkerRole[];
  readonly consumer: string;
  readonly jobs: WorkerJobsConfig | null;
  readonly notifierPollMs: number;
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
    if (token === undefined || token.length < MIN_JOBS_TOKEN_LENGTH) {
      throw new Error(
        `INTERNAL_JOBS_TOKEN must be set (at least ${String(MIN_JOBS_TOKEN_LENGTH)} characters) when eod role is enabled`,
      );
    }
    jobs = { host: values.INTERNAL_JOBS_HOST, port: values.INTERNAL_JOBS_PORT, token };
  }
  return {
    databaseUrl: values.DATABASE_URL,
    valkeyUrl: values.VALKEY_URL,
    marketClock: values.MARKET_CLOCK,
    roles,
    consumer: values.WORKER_CONSUMER,
    jobs,
    notifierPollMs: values.NOTIFIER_POLL_MS,
  };
}

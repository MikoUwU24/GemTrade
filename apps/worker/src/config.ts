import { z } from "zod";

const ALLOWED_ROLES = ["matcher"] as const;

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  VALKEY_URL: z.url().default("redis://localhost:6380/0"),
  MARKET_CLOCK: z.enum(["live", "replay"], {
    error: "MARKET_CLOCK must be one of: live, replay",
  }).default("live"),
  WORKER_ROLES: z.string().default("matcher"),
  WORKER_CONSUMER: z.string().min(1).default("matcher-1"),
});

export interface WorkerConfig {
  readonly databaseUrl: string;
  readonly valkeyUrl: string;
  readonly marketClock: "live" | "replay";
  readonly roles: readonly "matcher"[];
  readonly consumer: string;
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid worker environment: ${z.prettifyError(parsed.error)}`, {
      cause: parsed.error,
    });
  }
  const values = parsed.data;
  const rawRoles = values.WORKER_ROLES.split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);
  if (rawRoles.length === 0) {
    throw new Error(`WORKER_ROLES must include at least one role from: ${ALLOWED_ROLES.join(", ")}`);
  }
  for (const role of rawRoles) {
    if (role !== "matcher") {
      throw new Error(`Unknown worker role "${role}"; allowed roles: ${ALLOWED_ROLES.join(", ")}`);
    }
  }
  return {
    databaseUrl: values.DATABASE_URL,
    valkeyUrl: values.VALKEY_URL,
    marketClock: values.MARKET_CLOCK,
    roles: rawRoles as readonly "matcher"[],
    consumer: values.WORKER_CONSUMER,
  };
}

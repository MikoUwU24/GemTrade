import { z } from "zod";

const DEFAULT_PORT = 3001;
const MAX_PORT = 65_535;

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required, e.g. postgres://user:pass@host:5433/gemtrade"),
  API_PORT: z.coerce.number().int().min(1).max(MAX_PORT).default(DEFAULT_PORT),
});

export interface ApiConfig {
  readonly databaseUrl: string;
  readonly port: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid API environment: ${z.prettifyError(parsed.error)}`, {
      cause: parsed.error,
    });
  }
  return { databaseUrl: parsed.data.DATABASE_URL, port: parsed.data.API_PORT };
}

import type { z } from "zod";

/** Parses an external message; malformed JSON or a schema mismatch yields null (callers log and skip). */
export function parseJsonMessage<T>(schema: z.ZodType<T>, raw: string): T | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = schema.safeParse(decoded);
  return parsed.success ? parsed.data : null;
}

import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";

type RateLimitLogger = Pick<FastifyBaseLogger, "warn">;

export interface TakeTokenParams {
  readonly key: string;
  readonly capacity: number;
  readonly refillPerSecond: number;
  /** Epoch milliseconds; defaults to `Date.now()`. */
  readonly now?: number;
  readonly log?: RateLimitLogger;
}

export interface TakeTokenResult {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

const SINGLE_KEY_COUNT = 1;
const MIN_TUPLE_LENGTH = 2;
const DEFAULT_EVAL_TIMEOUT_MS = 50;
const WARN_THROTTLE_MS = 10_000;

interface WarnThrottleState {
  lastWarnMs: number;
  suppressed: number;
}

const warnThrottleByClient = new WeakMap<object, WarnThrottleState>();

interface ThrottledWarnOptions {
  readonly log: RateLimitLogger | undefined;
  readonly fields: Record<string, unknown>;
  readonly message: string;
}

function logThrottledWarn(redis: Redis, options: ThrottledWarnOptions): void {
  if (options.log === undefined) return;
  const wallNow = Date.now();
  const state = warnThrottleByClient.get(redis);
  if (state !== undefined && wallNow - state.lastWarnMs < WARN_THROTTLE_MS) {
    state.suppressed += 1;
    return;
  }
  const suppressed = state?.suppressed ?? 0;
  warnThrottleByClient.set(redis, { lastWarnMs: wallNow, suppressed: 0 });
  options.log.warn(suppressed > 0 ? { ...options.fields, suppressed } : options.fields, options.message);
}

async function evalWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Valkey rate-limit eval timed out after ${String(timeoutMs)}ms`)), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// Single atomic read-refill-consume-expire script so concurrent requests cannot race.
const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_per_second = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])

local bucket = redis.call("HMGET", key, "tokens", "last_ms")
local tokens = tonumber(bucket[1])
local last_ms = tonumber(bucket[2])

if tokens == nil or last_ms == nil then
  tokens = capacity
  last_ms = now_ms
else
  local elapsed_ms = math.max(0, now_ms - last_ms)
  tokens = math.min(capacity, tokens + (elapsed_ms / 1000.0) * refill_per_second)
end

local allowed = 0
local retry_after_seconds = 0
if tokens + 1e-12 >= 1 then
  tokens = math.max(0, tokens - 1)
  allowed = 1
else
  local missing = math.max(0, 1 - tokens)
  retry_after_seconds = math.max(1, math.ceil(missing / refill_per_second))
end

local ttl_ms = math.max(1000, math.ceil((capacity / refill_per_second) * 1000.0))
redis.call("HSET", key, "tokens", string.format("%.17g", tokens), "last_ms", string.format("%.17g", now_ms))
redis.call("PEXPIRE", key, ttl_ms)

return { allowed, retry_after_seconds }
`;

function parseScriptResult(raw: unknown, params: TakeTokenParams): TakeTokenResult {
  if (!Array.isArray(raw) || raw.length < MIN_TUPLE_LENGTH) {
    params.log?.warn({ key: params.key, raw }, "unexpected rate-limit script response; failing open");
    return { allowed: true, retryAfterSeconds: 0 };
  }
  const allowed = Number(raw[0]) === 1;
  const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil(Number(raw[1])));
  return { allowed, retryAfterSeconds };
}

/** Consumes one token from a Valkey token bucket; fails open fast with throttled warnings on Valkey error/unavailability. */
export async function takeToken(redis: Redis, params: TakeTokenParams): Promise<TakeTokenResult> {
  if (params.capacity <= 0 || params.refillPerSecond <= 0) {
    throw new RangeError("Rate-limit capacity and refillPerSecond must be positive numbers.");
  }
  if (typeof redis.status === "string" && redis.status !== "ready") {
    logThrottledWarn(redis, {
      log: params.log,
      fields: { key: params.key, status: redis.status },
      message: "valkey rate-limit client not ready; failing open",
    });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  const nowMs = params.now ?? Date.now();
  try {
    const raw = await evalWithTimeout(
      redis.eval(
        TOKEN_BUCKET_LUA,
        SINGLE_KEY_COUNT,
        params.key,
        params.capacity,
        params.refillPerSecond,
        nowMs,
      ),
      DEFAULT_EVAL_TIMEOUT_MS,
    );
    return parseScriptResult(raw, params);
  } catch (error: unknown) {
    logThrottledWarn(redis, {
      log: params.log,
      fields: { err: error, key: params.key },
      message: "valkey rate-limit error; failing open",
    });
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

import { ApiError } from "./client";

const MAX_RETRIES = 2;
const FIRST_SERVER_ERROR_STATUS = 500;

/** TanStack Query retry policy: 4xx answers are final, network/5xx failures get two more tries. */
export function shouldRetryRequest(failureCount: number, error: Error): boolean {
  const isClientError = error instanceof ApiError && error.status < FIRST_SERVER_ERROR_STATUS;
  return !isClientError && failureCount < MAX_RETRIES;
}

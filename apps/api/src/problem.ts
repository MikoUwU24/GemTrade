import { STATUS_CODES } from "node:http";

import type { AlertIssue, ChartLayoutResponse, Problem, ProblemCode } from "@gemtrade/contracts";

export const PROBLEM_CONTENT_TYPE = "application/problem+json";

// RFC 9457 §4.2.1: with type "about:blank" the title must be the HTTP status phrase.
const ABOUT_BLANK = "about:blank";
const BAD_REQUEST = 400;
const CLIENT_ERROR_MIN = 400;
const CLIENT_ERROR_MAX = 499;
const PRECONDITION_FAILED = 412;

export class InstrumentNotFound extends Error {
  constructor(readonly symbol: string) {
    super(`No instrument with symbol ${symbol}. Search /api/v1/instruments for valid symbols.`);
    this.name = "InstrumentNotFound";
  }
}

/** An expected outcome a route answers with a problem+json body, e.g. 429 LOGIN_LOCKED. */
export class ProblemError extends Error {
  /** Extra problem+json members; subclasses override it. */
  readonly extensions: {
    readonly currentVersion?: number;
    readonly current?: ChartLayoutResponse | null;
    readonly issues?: AlertIssue[];
  } = {};

  constructor(
    readonly status: number,
    readonly code: ProblemCode,
    detail: string,
  ) {
    super(detail);
    this.name = "ProblemError";
  }
}

interface ValidationFailure {
  readonly message: string;
  readonly validation: readonly unknown[];
}

function isValidationFailure(error: unknown): error is ValidationFailure {
  return error instanceof Error && Array.isArray((error as { validation?: unknown }).validation);
}

interface ClientError {
  readonly message: string;
  readonly statusCode: number;
}

// Fastify raises its own request errors (bad body, payload too large, ...) with a 4xx statusCode.
function isClientError(error: unknown): error is ClientError {
  if (!(error instanceof Error)) return false;
  const { statusCode } = error as { statusCode?: unknown };
  return (
    typeof statusCode === "number" &&
    statusCode >= CLIENT_ERROR_MIN &&
    statusCode <= CLIENT_ERROR_MAX
  );
}

export function notFoundProblem(method: string, url: string): Problem {
  return {
    type: ABOUT_BLANK,
    title: "Not Found",
    status: 404,
    detail: `No route ${method} ${url}. See /api/v1/openapi.json for the available endpoints.`,
    code: "NOT_FOUND",
  };
}

export function toProblem(error: unknown): Problem {
  if (isValidationFailure(error)) {
    return {
      type: ABOUT_BLANK,
      title: "Bad Request",
      status: 400,
      detail: error.message,
      code: "VALIDATION_FAILED",
    };
  }
  if (error instanceof InstrumentNotFound) {
    return {
      type: ABOUT_BLANK,
      title: "Not Found",
      status: 404,
      detail: error.message,
      code: "INSTRUMENT_NOT_FOUND",
    };
  }
  if (error instanceof ProblemError) {
    return {
      type: ABOUT_BLANK,
      title: STATUS_CODES[error.status] ?? "Error",
      status: error.status,
      detail: error.message,
      code: error.code,
      ...error.extensions,
    };
  }
  if (isClientError(error)) {
    return {
      type: ABOUT_BLANK,
      title: STATUS_CODES[error.statusCode] ?? "Bad Request",
      status: error.statusCode,
      detail: error.message,
      code: "VALIDATION_FAILED",
    };
  }
  return {
    type: ABOUT_BLANK,
    title: "Internal Server Error",
    status: 500,
    detail: "Unexpected server error; details are in the API log.",
    code: "INTERNAL",
  };
}

/** 412 for a stale If-Match; tells the client which version to reload. */
export class VersionConflictError extends ProblemError {
  override readonly extensions: { readonly currentVersion: number };

  constructor(currentVersion: number) {
    super(PRECONDITION_FAILED, "WATCHLIST_VERSION_CONFLICT", "The watchlist changed elsewhere; reload it and retry.");
    this.extensions = { currentVersion };
  }
}

export class ChartLayoutConflictError extends ProblemError {
  override readonly extensions: { readonly current: ChartLayoutResponse | null };

  constructor(current: ChartLayoutResponse | null) {
    super(PRECONDITION_FAILED, "CHART_LAYOUT_VERSION_CONFLICT", "The chart layout changed elsewhere; reload it and retry.");
    this.extensions = { current };
  }
}

/** 400 for an alert condition that passed JSON schema but failed semantic checks. */
export class AlertConditionInvalidError extends ProblemError {
  override readonly extensions: { readonly issues: AlertIssue[] };

  constructor(issues: readonly AlertIssue[]) {
    super(
      BAD_REQUEST,
      "ALERT_CONDITION_INVALID",
      "Alert condition failed semantic validation; inspect issues for details.",
    );
    this.extensions = { issues: [...issues] };
  }
}

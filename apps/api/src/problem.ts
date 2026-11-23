import type { Problem } from "@gemtrade/contracts";

export const PROBLEM_CONTENT_TYPE = "application/problem+json";

// RFC 9457 §4.2.1: with type "about:blank" the title must be the HTTP status phrase.
const ABOUT_BLANK = "about:blank";

export class InstrumentNotFound extends Error {
  constructor(readonly symbol: string) {
    super(`No instrument with symbol ${symbol}. Search /api/v1/instruments for valid symbols.`);
    this.name = "InstrumentNotFound";
  }
}

interface ValidationFailure {
  readonly message: string;
  readonly validation: readonly unknown[];
}

function isValidationFailure(error: unknown): error is ValidationFailure {
  return error instanceof Error && Array.isArray((error as { validation?: unknown }).validation);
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
  return {
    type: ABOUT_BLANK,
    title: "Internal Server Error",
    status: 500,
    detail: "Unexpected server error; details are in the API log.",
    code: "INTERNAL",
  };
}

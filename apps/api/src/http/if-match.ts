import { ProblemError } from "../problem.js";

const IF_MATCH_PATTERN = /^"?(\d+)"?$/;
const HTTP_BAD_REQUEST = 400;
const HTTP_PRECONDITION_REQUIRED = 428;

export function parseIfMatch(header: string | undefined): number {
  if (header === undefined) {
    throw new ProblemError(HTTP_PRECONDITION_REQUIRED, "PRECONDITION_REQUIRED",
      'Send the version you last read in an If-Match header, e.g. If-Match: "3".');
  }
  const match = IF_MATCH_PATTERN.exec(header.trim());
  const version = match?.[1] === undefined ? Number.NaN : Number(match[1]);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new ProblemError(HTTP_BAD_REQUEST, "VALIDATION_FAILED", 'If-Match must be a version such as "3" or 3.');
  }
  return version;
}

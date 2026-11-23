import { describe, expect, it } from "vitest";

import { InstrumentNotFound, ProblemError, toProblem } from "./problem.js";

const LIMIT_MESSAGE = "querystring/limit Too big: expected number to be <=5000";

function makeValidationError(): Error {
  return Object.assign(new Error(LIMIT_MESSAGE), {
    statusCode: 400,
    validationContext: "querystring",
    validation: [
      {
        keyword: "too_big",
        instancePath: "/limit",
        schemaPath: "#/limit/too_big",
        params: {},
        message: "Too big: expected number to be <=5000",
      },
    ],
  });
}

describe("toProblem", () => {
  it("maps a request validation error to 400 VALIDATION_FAILED", () => {
    const problem = toProblem(makeValidationError());
    expect(problem).toMatchObject({
      type: "about:blank",
      title: "Bad Request",
      status: 400,
      code: "VALIDATION_FAILED",
    });
    expect(problem.detail).toContain("limit");
  });

  it("maps InstrumentNotFound to 404 INSTRUMENT_NOT_FOUND naming the symbol", () => {
    const problem = toProblem(new InstrumentNotFound("XYZ"));
    expect(problem).toMatchObject({
      type: "about:blank",
      title: "Not Found",
      status: 404,
      code: "INSTRUMENT_NOT_FOUND",
    });
    expect(problem.detail).toContain("XYZ");
  });

  it("maps anything else to 500 INTERNAL without leaking the original message", () => {
    const problem = toProblem(new Error("password authentication failed for user gemtrade"));
    expect(problem).toMatchObject({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      code: "INTERNAL",
    });
    expect(JSON.stringify(problem)).not.toContain("password");
  });

  it("maps a ProblemError to its status, code and the status phrase as title", () => {
    const tooMany = 429;
    const problem = toProblem(new ProblemError(tooMany, "LOGIN_LOCKED", "Try again in 15 minutes."));
    expect(problem).toEqual({
      type: "about:blank",
      title: "Too Many Requests",
      status: tooMany,
      detail: "Try again in 15 minutes.",
      code: "LOGIN_LOCKED",
    });
  });
});

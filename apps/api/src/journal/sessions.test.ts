import { describe, expect, it } from "vitest";

import { createSessionCounter } from "./sessions.js";

describe("createSessionCounter", () => {
  const sessionsMondayToNextMonday = 4;
  const count = createSessionCounter(new Set(["2030-03-06"]));

  it("counts nothing for a same-day trip", () => {
    expect(count("2030-03-04", "2030-03-04")).toBe(0);
  });

  it("skips weekends and closed weekdays", () => {
    expect(count("2030-03-04", "2030-03-11")).toBe(sessionsMondayToNextMonday);
  });
});

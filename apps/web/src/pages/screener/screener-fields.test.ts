import { describe, expect, it } from "vitest";
import { parseViNumber } from "./screener-fields";

const VALUE_44500 = 44_500;
const VALUE_1300 = 1300;
const VALUE_15_5 = 15.5;
const VALUE_0_125 = 0.125;
const VALUE_NEG_0_125 = -0.125;
const VALUE_MILLION = 1_000_000;

describe("parseViNumber", () => {
  it("parses vi-VN grouped integers and comma decimals", () => {
    expect(parseViNumber("44.500")).toBe(VALUE_44500);
    expect(parseViNumber("1.300,0")).toBe(VALUE_1300);
    expect(parseViNumber("15,5")).toBe(VALUE_15_5);
    expect(parseViNumber("1.000.000")).toBe(VALUE_MILLION);
  });

  it("does not misparse 3-decimal fractions starting with 0. as thousand-grouped integers", () => {
    expect(parseViNumber("0.125")).toBe(VALUE_0_125);
    expect(parseViNumber("-0.125")).toBe(VALUE_NEG_0_125);
  });

  it("returns null for empty or non-numeric input", () => {
    expect(parseViNumber("")).toBeNull();
    expect(parseViNumber("   ")).toBeNull();
    expect(parseViNumber("abc")).toBeNull();
  });
});

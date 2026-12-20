import { describe, expect, it } from "vitest";
import {
  createInternationalPriceFormatter,
  createSymbolPriceFormatter,
  internationalMarketOf,
  marketClockCaption,
  marketZoneLabel,
} from "./market-display";

const AAPL_CENTS = 34_123;
const SAP_CENTS = 12_345;
const LVMH_CENTS = 70_010;
const VOD_HUNDREDTHS_OF_PENNY = 123_450;
const COMPASS_CENTS = 3_633;
const TOYOTA_TENTHS_OF_YEN = 28_340;

const normalizeSpaces = (text: string): string => text.replaceAll(/\s/gu, " ");

describe("international market display (F-31, BR-196)", () => {
  it.each([
    ["us", AAPL_CENTS, "341,23 US$"],
    ["xetra", SAP_CENTS, "123,45 €"],
    ["paris", LVMH_CENTS, "700,10 €"],
    ["lse", VOD_HUNDREDTHS_OF_PENNY, "1.234,50 GBX"],
    ["tse", TOYOTA_TENTHS_OF_YEN, "2.834,0 ¥"],
  ] as const)("formats a %s price of %i as %s", (market, price, expected) => {
    expect(normalizeSpaces(createInternationalPriceFormatter(market)(price))).toBe(expected);
  });

  it.each([
    ["CPG.L", "36,33 US$"],
    ["MTLN.L", "36,33 €"],
    ["VOD.L", "36,33 GBX"],
  ])("formats a %s price in the currency the symbol trades in", (symbol, expected) => {
    expect(normalizeSpaces(createSymbolPriceFormatter(symbol)(COMPASS_CENTS))).toBe(expected);
  });

  it("maps symbol suffixes to markets and leaves VN symbols alone", () => {
    expect(internationalMarketOf("SAP.DE")).toBe("xetra");
    expect(internationalMarketOf("VOD.L")).toBe("lse");
    expect(internationalMarketOf("MC.PA")).toBe("paris");
    expect(internationalMarketOf("7203.T")).toBe("tse");
    expect(internationalMarketOf("FPT")).toBeUndefined();
  });

  it("labels New York as ET, other exchanges as exchange time, VN as VN", () => {
    expect(marketZoneLabel("us")).toBe("ET");
    expect(marketZoneLabel("tse")).toBe("giờ sàn");
    expect(marketZoneLabel("vn")).toBe("VN");
    expect(marketClockCaption("paris")).toBe("Giờ Paris (Euronext)");
  });
});

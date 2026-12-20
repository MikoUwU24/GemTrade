import { describe, expect, it } from "vitest";
import { applyMarketChange, createDefaultSeasonForm, parseSeasonFormPayload } from "./season-form";

const EDITED_CAPITAL = "50.000";
// 2030-08-05 23:30 in VN and 2030-08-06 01:30 in Tokyo.
const AFTER_TOKYO_MIDNIGHT = new Date("2030-08-05T16:30:00.000Z");

describe("applyMarketChange (BR-199)", () => {
  it("suggests the market's capital and switches the account kind both ways", () => {
    const tokyo = applyMarketChange(createDefaultSeasonForm(), "tse");
    expect(tokyo).toMatchObject({ accountKind: "international", initialCashText: "15.000.000" });
    expect(applyMarketChange(tokyo, "vn")).toMatchObject({ accountKind: "base", initialCashText: "1.000.000.000" });
  });

  it("keeps a typed capital only between markets of one currency", () => {
    const xetra = {
      ...applyMarketChange(createDefaultSeasonForm(), "xetra"),
      initialCashText: EDITED_CAPITAL,
      initialCashEdited: true,
    };
    expect(applyMarketChange(xetra, "paris").initialCashText).toBe(EDITED_CAPITAL);
    expect(applyMarketChange(xetra, "tse").initialCashText).toBe("15.000.000");
  });

  it("moves an untouched default start to tomorrow in the market's time zone, but not a chosen one", () => {
    const defaults = createDefaultSeasonForm(AFTER_TOKYO_MIDNIGHT);
    expect(defaults.startsOn).toBe("2030-08-06");
    expect(applyMarketChange(defaults, "tse", AFTER_TOKYO_MIDNIGHT)).toMatchObject({
      startsOn: "2030-08-07",
      endsOn: "2030-09-07",
    });
    const chosen = { ...defaults, startsOn: "2030-10-01" };
    expect(applyMarketChange(chosen, "tse", AFTER_TOKYO_MIDNIGHT).startsOn).toBe("2030-10-01");
  });
});

describe("parseSeasonFormPayload per market (BR-199)", () => {
  it("checks the start against today on the exchange", () => {
    const form = {
      ...applyMarketChange(createDefaultSeasonForm(AFTER_TOKYO_MIDNIGHT), "tse", AFTER_TOKYO_MIDNIGHT),
      name: "Giải Tokyo",
    };
    expect(parseSeasonFormPayload(form, { now: AFTER_TOKYO_MIDNIGHT }).ok).toBe(true);
    expect(parseSeasonFormPayload({ ...form, startsOn: "2030-08-06" }, { now: AFTER_TOKYO_MIDNIGHT })).toEqual({
      ok: false,
      error: "Ngày bắt đầu phải sau ngày hôm nay (giờ của sàn).",
    });
  });

  it("refuses a fraction of a yen", () => {
    const form = { ...applyMarketChange(createDefaultSeasonForm(), "tse"), name: "Giải Tokyo", initialCashText: "100,5" };
    expect(parseSeasonFormPayload(form).ok).toBe(false);
  });
});

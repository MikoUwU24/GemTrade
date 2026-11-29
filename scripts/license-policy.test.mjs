import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkPackage } from "./license-policy.mjs";

function check(license, exceptions = new Map()) {
  const errors = [];
  checkPackage({ ecosystem: "pypi", name: "somepkg", license, exceptions, errors });
  return errors;
}

const GPL_EXCEPTION = new Map([
  ["pypi|somepkg", { license: "GNU General Public License v3 (GPLv3)", reason: "would be a mistake" }],
]);

describe("license policy denylist (Ruling 18d)", () => {
  for (const license of [
    "GNU General Public License v3 (GPLv3)",
    "GNU General Public License v2 or later (GPLv2+)",
    "GNU Affero General Public License v3",
    "AGPL-3.0-only",
    "GPL-3.0-or-later",
    "GPLv2",
    "MIT AND GPL-3.0-only",
    "GNU Lesser General Public License v3 (LGPLv3); GNU General Public License v3 (GPLv3)",
  ]) {
    it(`denies ${license}, even with an exception entry`, () => {
      assert.match(check(license).join("\n"), /is denied/);
      assert.match(check(license, GPL_EXCEPTION).join("\n"), /is denied/);
    });
  }

  for (const license of [
    "GNU Library or Lesser General Public License (LGPL)",
    "GNU Lesser General Public License v3 (LGPLv3)",
    "LGPL-3.0-only",
  ]) {
    it(`does not deny ${license} (it needs an exception instead)`, () => {
      assert.match(check(license).join("\n"), /not allowlisted and has no exception/);
    });
  }

  it("allows MIT", () => {
    assert.deepEqual(check("MIT License"), []);
  });
});

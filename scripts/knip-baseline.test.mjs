import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { collectIssueKeys, compareWithBaseline } from "./knip-baseline.mjs";

describe("knip baseline keys", () => {
  it("keys unused files by name, not [object Object] (knip 6 reports objects)", () => {
    const report = {
      issues: [
        { file: "apps/web/src/x.ts", files: [{ name: "apps/web/src/x.ts" }], exports: [{ name: "unused", line: 1 }] },
      ],
    };
    assert.deepEqual(collectIssueKeys(report), ["exports|apps/web/src/x.ts|unused", "files|apps/web/src/x.ts|apps/web/src/x.ts"]);
  });

  it("reports new issues and stale baseline entries", () => {
    const result = compareWithBaseline({ keys: ["exports|a.ts|kept", "exports|b.ts|new"], baseline: ["exports|a.ts|kept", "exports|c.ts|fixed"] });
    assert.deepEqual(result, { added: ["exports|b.ts|new"], stale: ["exports|c.ts|fixed"] });
  });
});

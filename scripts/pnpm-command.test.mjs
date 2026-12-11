import assert from "node:assert/strict";
import { test } from "node:test";

import { pnpmCommand } from "./pnpm-command.mjs";

test("runs pnpm's JS entry with node when pnpm launched the script", () => {
  const [file, args] = pnpmCommand(["exec", "knip"], { npm_execpath: "C:/pnpm/bin/pnpm.cjs" });
  assert.equal(file, process.execPath);
  assert.deepEqual(args, ["C:/pnpm/bin/pnpm.cjs", "exec", "knip"]);
});

test("falls back to the pnpm binary otherwise", () => {
  assert.deepEqual(pnpmCommand(["licenses"], {}), ["pnpm", ["licenses"]]);
  assert.deepEqual(pnpmCommand(["licenses"], { npm_execpath: "/usr/bin/pnpm" }), ["pnpm", ["licenses"]]);
});

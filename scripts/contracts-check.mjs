import { execFileSync } from "node:child_process";

import { pnpmCommand } from "./pnpm-command.mjs";

const GENERATED = ["packages/contracts/generated", "data/src/gemtrade_data/contracts"];

const [file, args] = pnpmCommand(["contracts:gen"]);
execFileSync(file, args, { stdio: "inherit" });

// git diff catches edited files, git status also catches new untracked ones.
const changed = execFileSync("git", ["status", "--porcelain", "--", ...GENERATED], { encoding: "utf8" }).trim();
if (changed) {
  console.error(`contracts:check: generated files are stale; run pnpm contracts:gen and commit:\n${changed}`);
  execFileSync("git", ["--no-pager", "diff", "--stat", "--", ...GENERATED], { stdio: "inherit" });
  process.exit(1);
}
console.log("contracts:check: generated files are current");

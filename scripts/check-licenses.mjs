import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { checkPackage } from "./license-policy.mjs";
import { pnpmCommand } from "./pnpm-command.mjs";

const EXCEPTIONS_PATH = resolve(process.cwd(), "license-exceptions.json");
const MAX_BUFFER = 32 * 1024 * 1024;
// 6.x joins the License-Expression/License field with the classifiers ("MIT; MIT License") and
// can inline whole license texts, which the classifier-based policy cannot normalize.
const PIP_LICENSES = "pip-licenses==5.5.1";

function loadExceptions() {
  const rows = JSON.parse(readFileSync(EXCEPTIONS_PATH, "utf8"));
  const map = new Map();
  for (const row of rows) {
    if (!row.reason || typeof row.reason !== "string") {
      throw new Error(`license-exceptions.json entry for ${row.ecosystem}:${row.package} is missing a reason`);
    }
    map.set(`${row.ecosystem}|${row.package.toLowerCase()}`, row);
  }
  return map;
}

function checkNpm(exceptions, errors) {
  const [file, args] = pnpmCommand(["licenses", "list", "--prod", "--filter=!@gemtrade/eslint-config", "--json"]);
  const raw = execFileSync(file, args, {
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const byLicense = JSON.parse(raw);
  for (const [license, entries] of Object.entries(byLicense)) {
    for (const entry of entries) {
      checkPackage({ ecosystem: "npm", name: entry.name, license, exceptions, errors });
    }
  }
}

function loadProductionPypiNames() {
  const exported = execFileSync(
    "uv",
    ["export", "--project", "data", "--no-dev", "--frozen", "--no-hashes"],
    { encoding: "utf8", maxBuffer: MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"] },
  );
  const names = new Set();
  for (const line of exported.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("-")) continue;
    const match = /^([A-Za-z0-9_.-]+)/.exec(trimmed);
    if (match) names.add(match[1].toLowerCase().replaceAll("_", "-"));
  }
  return names;
}

function checkPypi(exceptions, errors) {
  const productionNames = loadProductionPypiNames();
  const raw = execFileSync(
    "uv",
    ["run", "--project", "data", "--no-dev", "--with", PIP_LICENSES, "pip-licenses", "--format=json"],
    { encoding: "utf8", maxBuffer: MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"] },
  );
  const rows = JSON.parse(raw);
  for (const row of rows) {
    const packageKey = row.Name.toLowerCase().replaceAll("_", "-");
    if (!productionNames.has(packageKey)) continue;
    checkPackage({ ecosystem: "pypi", name: row.Name, license: row.License, exceptions, errors });
  }
}

const exceptions = loadExceptions();
const errors = [];
checkNpm(exceptions, errors);
checkPypi(exceptions, errors);

if (errors.length > 0) {
  for (const error of errors) {
    console.error(error);
  }
  process.exit(1);
}
console.log("license: all production dependencies allowed");

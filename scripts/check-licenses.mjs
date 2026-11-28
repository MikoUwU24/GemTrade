import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ALLOWED_LICENSES = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD",
]);

const CLASSIFIER_TO_SPDX = new Map([
  ["MIT License", "MIT"],
  ["Apache Software License", "Apache-2.0"],
  ["BSD License", "BSD-3-Clause"],
  ["3-Clause BSD License", "BSD-3-Clause"],
  ["2-Clause BSD License", "BSD-2-Clause"],
  ["ISC License (ISCL)", "ISC"],
  ["Mozilla Public License 2.0 (MPL 2.0)", "MPL-2.0"],
  ["Python Software Foundation License", "PSF-2.0"],
  ["GNU Library or Lesser General Public License (LGPL)", "LGPL-3.0-only"],
]);

const DENIED_PATTERNS = [/\bGPL\b/i, /\bAGPL\b/i, /\bSSPL\b/i, /Commons-Clause/i];
const EXCEPTIONS_PATH = resolve(process.cwd(), "license-exceptions.json");
const MAX_BUFFER = 32 * 1024 * 1024;

function normalizeLicense(raw) {
  const trimmed = raw.trim();
  if (CLASSIFIER_TO_SPDX.has(trimmed)) return CLASSIFIER_TO_SPDX.get(trimmed);
  return trimmed
    .split(/\s*;\s*/)
    .map((part) => CLASSIFIER_TO_SPDX.get(part.trim()) ?? part.trim())
    .join(" AND ");
}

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

function isDenied(license) {
  return DENIED_PATTERNS.some((pattern) => pattern.test(license));
}

function isAllowedOrCompound(license) {
  if (ALLOWED_LICENSES.has(license)) return true;
  if (license.includes(" OR ")) {
    return license
      .split(/\s+OR\s+/)
      .some((part) => ALLOWED_LICENSES.has(part.replace(/^[()]+|[()]+$/g, "").trim()));
  }
  if (license.includes(" AND ")) {
    return license
      .split(/\s+AND\s+/)
      .every((part) => ALLOWED_LICENSES.has(part.replace(/^[()]+|[()]+$/g, "").trim()));
  }
  return false;
}

function checkPackage(input) {
  const { ecosystem, name, license, exceptions, errors } = input;
  const normalized = normalizeLicense(license);
  if (isDenied(normalized)) {
    errors.push(`license: ${ecosystem} ${name} ${normalized} is denied`);
    return;
  }
  if (isAllowedOrCompound(normalized)) return;
  const exception = exceptions.get(`${ecosystem}|${name.toLowerCase()}`);
  if (exception && exception.license === normalized) return;
  errors.push(`license: ${ecosystem} ${name} ${normalized} is not allowlisted and has no exception`);
}

function checkNpm(exceptions, errors) {
  const raw = execFileSync("pnpm", ["licenses", "list", "--prod", "--filter=!@gemtrade/eslint-config", "--json"], {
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
    ["export", "--project", "data", "--no-dev", "--extra", "events", "--frozen", "--no-hashes"],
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
    ["run", "--project", "data", "--no-dev", "--extra", "events", "--with", "pip-licenses", "pip-licenses", "--format=json"],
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

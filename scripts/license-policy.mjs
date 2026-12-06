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

// Absolute (Ruling 18d): checked on the raw string too, before any exception lookup. PyPI
// classifiers spell GPL as "GNU General Public License v3 (GPLv3)", where \bGPL\b misses
// "GPLv3"; the Lesser/Library GPL is not denied (it needs a reviewed exception instead).
const DENIED_PATTERNS = [
  /\bA?GPL\b/i,
  /\bA?GPL(?:v\d|-\d)/i,
  /\b(?:Affero )?General Public License/i,
  /\bSSPL\b/i,
  /Commons-Clause/i,
];
const LESSER_GPL = /\b(?:Lesser|Library)\b.*General Public License|\bLGPL/i;

function normalizeLicense(raw) {
  const trimmed = raw.trim();
  if (CLASSIFIER_TO_SPDX.has(trimmed)) return CLASSIFIER_TO_SPDX.get(trimmed);
  return trimmed
    .split(/\s*;\s*/)
    .map((part) => CLASSIFIER_TO_SPDX.get(part.trim()) ?? part.trim())
    .join(" AND ");
}

function isDeniedPart(part) {
  if (LESSER_GPL.test(part)) return false;
  return DENIED_PATTERNS.some((pattern) => pattern.test(part));
}

function isDenied(license) {
  return license.split(/\s*(?:;|\bOR\b|\bAND\b)\s*/).some((part) => isDeniedPart(part));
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

function hasValidDualLicenseChoice(normalized, exception) {
  if (!exception || exception.license !== normalized) return false;
  if (typeof exception.chosenLicense !== "string" || !exception.chosenLicense.trim()) return false;
  const chosen = exception.chosenLicense.trim();
  if (isDenied(chosen)) return false;
  const parts = normalized.split(/\s+AND\s+/).map((part) => part.trim());
  return parts.includes(chosen);
}

export function checkPackage(input) {
  const { ecosystem, name, license, exceptions, errors } = input;
  const normalized = normalizeLicense(license);
  const exception = exceptions.get(`${ecosystem}|${name.toLowerCase()}`);
  if (hasValidDualLicenseChoice(normalized, exception)) return;
  if (isDenied(license) || isDenied(normalized)) {
    errors.push(`license: ${ecosystem} ${name} ${normalized} is denied`);
    return;
  }
  if (isAllowedOrCompound(normalized)) return;
  if (exception && exception.license === normalized) return;
  errors.push(`license: ${ecosystem} ${name} ${normalized} is not allowlisted and has no exception`);
}

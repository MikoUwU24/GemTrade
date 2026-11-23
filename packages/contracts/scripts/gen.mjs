import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { INDICATOR_CATALOG, indicatorParamsSchema } from "../dist/index.js";

const JSON_INDENT = 2;
const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = join(PACKAGE_DIR, "..", "..");
const GENERATED_DIR = join(PACKAGE_DIR, "generated");
const CATALOG_PATH = join(GENERATED_DIR, "indicator-catalog.json");
const PARAMS_SCHEMA_PATH = join(GENERATED_DIR, "schema", "indicator-params.schema.json");
const PYTHON_CONTRACTS_DIR = join(REPO_ROOT, "data", "src", "gemtrade_data", "contracts");
const PYTHON_MODELS_PATH = join(PYTHON_CONTRACTS_DIR, "_generated.py");

const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, undefined, JSON_INDENT)}\n`);
};

// Paths are passed relative to the repo root so the header datamodel-codegen writes
// is identical on every machine; otherwise `contracts:check` would report drift.
const runInRepo = (command, args) => {
  execFileSync(command, args, { cwd: REPO_ROOT, stdio: "inherit" });
};

const fromRepoRoot = (path) => relative(REPO_ROOT, path);

const generatePythonModels = () => {
  const output = fromRepoRoot(PYTHON_MODELS_PATH);
  runInRepo("uv", [
    "run",
    "--project",
    "data",
    "datamodel-codegen",
    "--input",
    fromRepoRoot(PARAMS_SCHEMA_PATH),
    "--input-file-type",
    "jsonschema",
    "--output-model-type",
    "pydantic_v2.BaseModel",
    "--target-python-version",
    "3.12",
    "--field-constraints",
    "--use-title-as-name",
    "--disable-timestamp",
    "--no-formatters",
    "--output",
    output,
  ]);
  // Format first: ruff check reports long lines that only the formatter can wrap.
  runInRepo("uv", ["run", "--project", "data", "ruff", "format", "--quiet", output]);
  runInRepo("uv", ["run", "--project", "data", "ruff", "check", "--fix", "--quiet", output]);
};

writeJson(CATALOG_PATH, INDICATOR_CATALOG);
writeJson(PARAMS_SCHEMA_PATH, z.toJSONSchema(indicatorParamsSchema));
mkdirSync(PYTHON_CONTRACTS_DIR, { recursive: true });
copyFileSync(CATALOG_PATH, join(PYTHON_CONTRACTS_DIR, "indicator_catalog.json"));
generatePythonModels();

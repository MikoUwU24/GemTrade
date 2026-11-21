import { defineConfig } from "eslint/config";
import base from "./base.mjs";

// Lints fixture files only. Fixtures are intentionally non-compliant.
export default defineConfig([
  ...base,
  { files: ["fixtures/**/*.ts"] },
]);

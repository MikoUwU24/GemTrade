import { defineConfig } from "eslint/config";
import base from "@gemtrade/eslint-config/base";

/**
 * Root config: lints imperative setup scripts under `scripts/**`.
 * Per `.claude/rules/90-carve-outs.md`, one-shot scripts have intentional
 * side effects, so complexity/length/magic-number rules are off.
 * Workspace packages are linted by their own configs through `turbo lint`.
 */
export default defineConfig([
  ...base,
  {
    files: ["scripts/**/*.mjs"],
    rules: {
      complexity: "off",
      "max-lines-per-function": "off",
      "no-magic-numbers": "off",
      "sonarjs/no-duplicate-string": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
]);

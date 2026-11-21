import tseslint from "typescript-eslint";
import baseConfig from "./base.mjs";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";

/**
 * React preset: base + React-specific rules (SOLID for components).
 * Source: docs/superpowers/specs/2026-05-28-clean-code-rules-design.md
 */
export default tseslint.config(
  ...baseConfig,
  {
    files: ["**/*.{jsx,tsx}"],
    plugins: { react, "react-hooks": reactHooks },
    rules: {
      // Hard rules.
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      "react/jsx-key": "error",
      "react/no-direct-mutation-state": "error",
      "react/no-unknown-property": "error",

      // Warn-only.
      "react/jsx-no-bind": "warn",
      "react/jsx-no-useless-fragment": "warn",
      "react/self-closing-comp": "warn",
    },
  },
);

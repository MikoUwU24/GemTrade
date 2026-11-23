import tseslint from "typescript-eslint";
import promise from "eslint-plugin-promise";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";

/**
 * Base preset: TypeScript + clean-code-js mechanical rules.
 * Source: docs/superpowers/specs/2026-05-28-clean-code-rules-design.md
 */
export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/.next/**",
      "**/coverage/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    plugins: { promise, sonarjs, unicorn },
    rules: {
      // PR 1 baseline: all rules at warn. Promoted to error in PR 3 once
      // baseline cleanup completes. Source: spec "Rollout Plan" section.
      "max-params": ["warn", { max: 3 }],
      "no-empty": ["warn", { allowEmptyCatch: false }],
      "no-param-reassign": ["warn", { props: true }],
      "no-global-assign": "warn",
      "no-extend-native": "warn",
      "no-magic-numbers": [
        "warn",
        { ignore: [0, 1, -1], ignoreArrayIndexes: true, enforceConst: true },
      ],
      "promise/catch-or-return": "warn",
      "promise/no-callback-in-promise": "warn",
      "@typescript-eslint/naming-convention": [
        "warn",
        { selector: "default", format: ["camelCase"], leadingUnderscore: "allow" },
        { selector: "variable", format: ["camelCase", "UPPER_CASE", "PascalCase"], leadingUnderscore: "allow" },
        { selector: "function", format: ["camelCase", "PascalCase"] },
        { selector: "import", format: ["camelCase", "PascalCase"] },
        { selector: "typeLike", format: ["PascalCase"] },
        { selector: "enumMember", format: ["UPPER_CASE", "PascalCase"] },
        { selector: ["objectLiteralProperty", "typeProperty"], format: null },
      ],

      // Warn-only (tightened in PR 3).
      complexity: ["warn", 15],
      "max-lines-per-function": ["warn", { max: 50, skipBlankLines: true, skipComments: true }],
      "sonarjs/cognitive-complexity": ["warn", 20],
      "sonarjs/no-duplicate-string": ["warn", { threshold: 5 }],
      "@typescript-eslint/no-explicit-any": "warn",
      "unicorn/prevent-abbreviations": [
        "warn",
        {
          allowList: { db: true, req: true, res: true, id: true, env: true, ref: true, args: true, props: true, params: true },
          // allowList only matches whole names; this also permits compounds like `indicatorParamsSchema`.
          replacements: { params: false },
        },
      ],
    },
  },
);

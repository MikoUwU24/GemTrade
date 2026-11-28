import { defineConfig } from "eslint/config";
import base from "@gemtrade/eslint-config/base";

export default defineConfig([
  ...base,
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: ["kysely", "pg", "ioredis", "@gemtrade/db"],
          patterns: ["node:*"],
        },
      ],
    },
  },
]);

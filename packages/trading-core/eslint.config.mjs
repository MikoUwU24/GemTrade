import { defineConfig } from "eslint/config";
import base from "@gemtrade/eslint-config/base";

export default defineConfig([
  { ignores: [".stryker-tmp/**", "reports/**"] },
  ...base,
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts"],
    rules: {
      // Keep in sync with .dependency-cruiser.cjs (trading-core-no-io / trading-core-no-node-core).
      "no-restricted-imports": [
        "error",
        {
          paths: [
            "kysely",
            "pg",
            "ioredis",
            "@gemtrade/db",
            "@gemtrade/trading-store",
            "@gemtrade/notification-store",
            "@gemtrade/screener",
          ],
          patterns: ["node:*"],
        },
      ],
    },
  },
]);

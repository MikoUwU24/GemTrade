/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  packageManager: "pnpm",
  testRunner: "vitest",
  plugins: ["@stryker-mutator/vitest-runner"],
  inPlace: true,
  mutate: ["src/**/*.ts", "!src/**/*.test.ts", "!src/index.ts"],
  reporters: ["clear-text", "progress", "html"],
  htmlReporter: { fileName: "reports/mutation/index.html" },
  ignoreStatic: true,
  thresholds: { high: 90, low: 80, break: 73 },
};

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "trading-core-no-io",
      comment:
        "trading-core is pure domain logic: no DB/Redis/Node-core IO. Keep in sync with packages/trading-core/eslint.config.mjs no-restricted-imports.",
      severity: "error",
      from: {
        path: "^packages/trading-core/src/",
        pathNot: "\\.test\\.ts$",
      },
      to: {
        path: "(^node_modules/(kysely|pg|ioredis)/|^packages/db/|^(kysely|pg|ioredis)$)",
      },
    },
    {
      name: "trading-core-no-node-core",
      comment:
        "trading-core must not depend on Node core modules. Keep in sync with packages/trading-core/eslint.config.mjs.",
      severity: "error",
      from: {
        path: "^packages/trading-core/src/",
        pathNot: "\\.test\\.ts$",
      },
      to: {
        dependencyTypes: ["core"],
      },
    },
    {
      name: "apps-no-cross-import",
      comment: "Apps must not import from another app.",
      severity: "error",
      from: {
        path: "^apps/([^/]+)/",
      },
      to: {
        path: "^apps/",
        pathNot: "^apps/$1/",
      },
    },
    {
      name: "web-no-server-packages",
      comment: "Web app must not import server-only packages (db, trading-store, kysely, pg, ioredis, fastify). E2E tests may use pg.",
      severity: "error",
      from: {
        path: "^apps/web/",
        pathNot: "^apps/web/e2e/",
      },
      to: {
        path: "(^packages/(db|trading-store)/|node_modules/(kysely|pg|ioredis|fastify)/)",
      },
    },
    {
      name: "no-circular",
      comment: "Disallow circular dependencies across packages and apps.",
      severity: "error",
      from: {},
      to: {
        circular: true,
      },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    exclude: {
      path: "dist",
    },
    tsPreCompilationDeps: false,
    tsConfig: {
      fileName: "tsconfig.base.json",
    },
  },
};

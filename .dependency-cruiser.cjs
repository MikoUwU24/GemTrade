// Workspace packages export their built dist and are not resolved from source, so a rule
// on "^packages/db/" never matches an `@gemtrade/db` import (depcruise reports it with
// resolved = "@gemtrade/db"). npm packages resolve into pnpm's store
// (node_modules/.pnpm/<pkg>@<ver>/node_modules/<pkg>/...), so the npm pattern is left
// unanchored. Rules match both the bare module name and every resolved form.
const npmModule = (names) => `node_modules/(${names})/|^(${names})(/|$)`;
const workspacePackage = (names) => `^@gemtrade/(${names})(/|$)|^packages/(${names})/`;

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
        path: [npmModule("kysely|pg|ioredis"), workspacePackage("db|trading-store|notification-store|screener|mailer")],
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
      comment: "Web app must not import server-only packages (db, trading-store, notification-store, screener, kysely, pg, ioredis, fastify). E2E tests may use pg.",
      severity: "error",
      from: {
        path: "^apps/web/",
        pathNot: "^apps/web/e2e/",
      },
      to: {
        path: [workspacePackage("db|trading-store|notification-store|screener|mailer"), npmModule("kysely|pg|ioredis|fastify")],
      },
    },
    {
      name: "no-circular",
      comment:
        "Disallow circular imports inside a package or app. Cycles between workspace packages are refused by turbo's package graph (pnpm build fails).",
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
    // Only our own build output: npm packages resolve into their dist/, and excluding that
    // would silently drop the very edges the npm rules look for.
    exclude: {
      path: "^(apps|packages)/[^/]+/dist/",
    },
    // Type-only imports count: `import type { DB } from "@gemtrade/db"` still couples the web to the server.
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: "tsconfig.base.json",
    },
  },
};

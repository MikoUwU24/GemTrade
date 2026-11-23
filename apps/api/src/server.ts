import { closeDb, createDb } from "@gemtrade/db";

import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);
const app = buildApp({ db }, { logger: true });
app.addHook("onClose", async () => closeDb(db));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, "shutting down");
    app.close().catch((error: unknown) => {
      app.log.error({ err: error }, "shutdown failed");
      process.exitCode = 1;
    });
  });
}

await app.listen({ port: config.port, host: "0.0.0.0" });

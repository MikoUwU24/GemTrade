const SUBSCRIPTION_FIELDS = ["sub", "psub", "ssub"] as const;

function parseClientFields(line: string): ReadonlyMap<string, string> {
  return new Map(
    line.split(" ").map((token) => {
      const separator = token.indexOf("=");
      return [token.slice(0, separator), token.slice(separator + 1)] as const;
    }),
  );
}

/**
 * Pub/sub ignores the selected db, so a dev api/worker/processor on another db of the same
 * Valkey receives (and reacts to) the replay clock and order events this suite publishes.
 * Returns those subscribers from a CLIENT LIST reply; the connection's `db` is the one it
 * selected before subscribing.
 */
export function foreignSubscribers(clientListReply: string, ownDatabase: number): readonly string[] {
  return clientListReply
    .split(/\r?\n/)
    .filter((line) => line.startsWith("id="))
    .map((line) => parseClientFields(line))
    .filter((fields) => SUBSCRIPTION_FIELDS.some((field) => Number(fields.get(field) ?? 0) > 0))
    .filter((fields) => fields.get("db") !== String(ownDatabase))
    .map((fields) => `addr=${fields.get("addr") ?? "?"} db=${fields.get("db") ?? "?"} name=${fields.get("name") ?? ""}`);
}

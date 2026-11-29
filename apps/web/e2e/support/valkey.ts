import { createConnection } from "node:net";

const DEFAULT_VALKEY_HOST = "127.0.0.1";
const DEFAULT_VALKEY_PORT = 6380;

function encodeCommand(parts: readonly string[]): string {
  const lines = [`*${parts.length}`, ...parts.flatMap((part) => [`$${Buffer.byteLength(part)}`, part])];
  return `${lines.join("\r\n")}\r\n`;
}

export async function valkeyCommands(
  commands: readonly (readonly string[])[],
  options?: { readonly db?: number },
): Promise<string> {
  const allCommands: (readonly string[])[] =
    options?.db === undefined ? [...commands] : [["SELECT", String(options.db)], ...commands];
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = createConnection({ host: DEFAULT_VALKEY_HOST, port: DEFAULT_VALKEY_PORT }, () => {
      for (const command of allCommands) {
        socket.write(encodeCommand(command));
      }
      socket.write(encodeCommand(["QUIT"]));
    });
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("close", () => {
      const output = Buffer.concat(chunks).toString("utf8");
      const errorMatch = /(?:^|\r\n)-([^\r\n]+)/.exec(output);
      if (errorMatch) {
        reject(new Error(`Valkey command failed: ${errorMatch[1]}`));
        return;
      }
      resolve(output);
    });
    socket.on("error", reject);
  });
}

import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";

export const REPLAY_SHIFT_DAYS = 1141;
const MS_PER_DAY = 86_400_000;
const READY_TIMEOUT_MS = 20_000;
const POLL_MS = 100;
const STOP_TIMEOUT_MS = 5_000;
const HTTP_OK = 200;

export function shiftBarMs(ms: number): number {
  return ms + REPLAY_SHIFT_DAYS * MS_PER_DAY;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close(() => reject(new Error("Expected numeric port")));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

export interface RunningProcess {
  readonly stop: () => Promise<void>;
}

function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, STOP_TIMEOUT_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

async function waitForReady(input: {
  readonly name: string;
  readonly child: ChildProcess;
  readonly readyUrl: string;
  readonly stderrChunks: string[];
}): Promise<void> {
  const { name, child, readyUrl, stderrChunks } = input;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`${name} exited early with code ${child.exitCode}:\n${stderrChunks.join("")}`);
    }
    try {
      const res = await fetch(readyUrl);
      if (res.status === HTTP_OK) return;
    } catch {
      // Not listening yet; keep polling.
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  await stopChild(child);
  throw new Error(`${name} did not become ready at ${readyUrl} within ${READY_TIMEOUT_MS}ms:\n${stderrChunks.join("")}`);
}

export async function startProcess(input: {
  readonly name: string;
  readonly script: string;
  readonly env: Readonly<Record<string, string>>;
  readonly readyUrl: string;
}): Promise<RunningProcess> {
  const child = spawn(process.execPath, [input.script], {
    env: { ...process.env, ...input.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stderrChunks: string[] = [];
  child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk.toString("utf8")));
  await waitForReady({ name: input.name, child, readyUrl: input.readyUrl, stderrChunks });
  return { stop: () => stopChild(child) };
}

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import type { Registry } from "prom-client";

const DEFAULT_HOST = "127.0.0.1";
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_INTERNAL_ERROR = 500;
const METRICS_PATH = "/metrics";

export interface MetricsServerOptions {
  readonly port: number;
  readonly host?: string;
  readonly registry: Registry;
  readonly onError?: (error: unknown) => void;
}

export interface MetricsServerHandle {
  readonly server: Server;
  readonly port: number;
  close(): Promise<void>;
}

function readPathname(rawUrl: string | undefined): string {
  try {
    return new URL(rawUrl ?? "/", `http://${DEFAULT_HOST}`).pathname;
  } catch {
    return "";
  }
}

async function handleMetricsRequest(
  request: IncomingMessage,
  response: ServerResponse,
  registry: Registry,
): Promise<void> {
  if (request.method !== "GET" || readPathname(request.url) !== METRICS_PATH) {
    response.writeHead(HTTP_NOT_FOUND, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not Found");
    return;
  }
  const payload = await registry.metrics();
  response.writeHead(HTTP_OK, {
    "Content-Type": registry.contentType,
    "Cache-Control": "no-store",
  });
  response.end(payload);
}

function listenServer(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("Metrics server did not bind to a TCP address"));
        return;
      }
      resolve(address.port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/** Starts an isolated private HTTP listener serving `GET /metrics` bound strictly to 127.0.0.1 by default. */
export async function startMetricsServer(options: MetricsServerOptions): Promise<MetricsServerHandle> {
  const host = options.host ?? DEFAULT_HOST;
  const server = createServer((request, response) => {
    handleMetricsRequest(request, response, options.registry).catch((error: unknown) => {
      if (options.onError !== undefined) {
        options.onError(error);
      } else {
        console.error("Failed to collect metrics:", error);
      }
      if (!response.headersSent) {
        response.writeHead(HTTP_INTERNAL_ERROR, { "Content-Type": "text/plain; charset=utf-8" });
      }
      response.end("Failed to collect metrics");
    });
  });

  const port = await listenServer(server, options.port, host);
  return {
    server,
    port,
    close(): Promise<void> {
      return new Promise((resolve, reject) => {
        server.closeIdleConnections();
        server.close((error) => {
          if (error !== undefined) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    },
  };
}

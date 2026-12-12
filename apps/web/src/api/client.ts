import {
  barsResponseSchema,
  instrumentsResponseSchema,
  problemSchema,
  type BarsQuery,
  type BarsResponse,
  type ChartLayoutResponse,
  type InstrumentsQuery,
  type InstrumentsResponse,
  type ProblemCode,
} from "@gemtrade/contracts";
import type { ZodType } from "zod";

const API_PREFIX = "/api/v1";
const HTTP_NO_CONTENT = 204;
// The session cookie is HttpOnly and same-site; the API also rejects writes lacking a browser Origin header.
const SAME_ORIGIN = { credentials: "same-origin" } as const;

export interface ApiIssue {
  readonly path: string;
  readonly code: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: ProblemCode;
  readonly detail?: string;
  readonly issues?: readonly ApiIssue[];
  readonly current?: ChartLayoutResponse | null;

  constructor(fields: {
    status: number;
    code: ProblemCode;
    detail?: string;
    issues?: readonly ApiIssue[];
    current?: ChartLayoutResponse | null;
  }) {
    super(`API error ${fields.status} ${fields.code}${fields.detail ? `: ${fields.detail}` : ""}`);
    this.name = "ApiError";
    this.status = fields.status;
    this.code = fields.code;
    this.detail = fields.detail;
    this.issues = fields.issues;
    this.current = fields.current;
  }
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface SendOptions {
  readonly body?: unknown;
  /** Extra request headers, e.g. `If-Match` for optimistic watchlist writes. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Binary body sent as-is with its own MIME type (blog image upload); takes the place of `body`. */
  readonly rawBody?: Blob;
}

export interface DownloadResult {
  readonly blob: Blob;
  readonly filename: string | null;
}

export interface ApiClient {
  /** Same-origin JSON request under /api/v1. Resolves to the parsed body, or undefined for 204. */
  send(method: HttpMethod, path: string, options?: SendOptions): Promise<unknown>;
  /** Same-origin binary/text download under /api/v1 (e.g. CSV export). */
  sendBlob?(method: HttpMethod, path: string, options?: SendOptions): Promise<DownloadResult>;
  getBars(query: BarsQuery): Promise<BarsResponse>;
  searchInstruments(query: InstrumentsQuery): Promise<InstrumentsResponse>;
}

const toQueryString = (query: Record<string, string | number | undefined>): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  return params.toString();
};

// Non-problem error bodies (proxy 502, HTML error pages) still need a typed failure.
const readApiError = async (response: Response): Promise<ApiError> => {
  const body: unknown = await response.json().catch(() => undefined);
  const problem = problemSchema.safeParse(body);
  if (!problem.success) return new ApiError({ status: response.status, code: "INTERNAL" });
  return new ApiError({
    status: response.status,
    code: problem.data.code,
    detail: problem.data.detail,
    issues: problem.data.issues,
    current: problem.data.current,
  });
};

const FILENAME_PATTERN = /filename="([^"]+)"/i;

const readDispositionFilename = (response: Response): string | null => {
  const disposition = response.headers.get("content-disposition");
  if (!disposition) return null;
  return FILENAME_PATTERN.exec(disposition)?.[1] ?? null;
};

function requestBody(options: SendOptions): Pick<RequestInit, "headers" | "body"> {
  if (options.rawBody !== undefined) {
    return { headers: { "content-type": options.rawBody.type, ...options.headers }, body: options.rawBody };
  }
  const hasBody = options.body !== undefined;
  return {
    headers: { ...(hasBody ? { "content-type": "application/json" } : {}), ...options.headers },
    body: hasBody ? JSON.stringify(options.body) : undefined,
  };
}

export function createApiClient(fetchImpl: typeof fetch, baseUrl = ""): ApiClient {
  async function request<T>(
    path: string,
    query: Record<string, string | number | undefined>,
    schema: ZodType<T>,
  ): Promise<T> {
    const response = await fetchImpl(`${baseUrl}${API_PREFIX}${path}?${toQueryString(query)}`, SAME_ORIGIN);
    if (!response.ok) throw await readApiError(response);
    return schema.parse(await response.json());
  }

  async function sendRaw(method: HttpMethod, path: string, options: SendOptions = {}): Promise<Response> {
    const response = await fetchImpl(`${baseUrl}${API_PREFIX}${path}`, {
      ...SAME_ORIGIN,
      method,
      ...requestBody(options),
    });
    if (!response.ok) throw await readApiError(response);
    return response;
  }

  async function send(method: HttpMethod, path: string, options: SendOptions = {}): Promise<unknown> {
    const response = await sendRaw(method, path, options);
    return response.status === HTTP_NO_CONTENT ? undefined : response.json();
  }

  async function sendBlob(method: HttpMethod, path: string, options: SendOptions = {}): Promise<DownloadResult> {
    const response = await sendRaw(method, path, options);
    return { blob: await response.blob(), filename: readDispositionFilename(response) };
  }

  return {
    send,
    sendBlob,
    getBars: ({ symbol, tf, from, to, limit }) =>
      request("/bars", { symbol, tf, from, to, limit }, barsResponseSchema),
    searchInstruments: ({ q, limit }) =>
      request("/instruments", { q, limit }, instrumentsResponseSchema),
  };
}

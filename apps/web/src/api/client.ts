import {
  barsResponseSchema,
  instrumentsResponseSchema,
  problemSchema,
  type BarsQuery,
  type BarsResponse,
  type InstrumentsQuery,
  type InstrumentsResponse,
  type ProblemCode,
} from "@gemtrade/contracts";
import type { ZodType } from "zod";

const API_PREFIX = "/api/v1";

export class ApiError extends Error {
  readonly status: number;
  readonly code: ProblemCode;
  readonly detail?: string;

  constructor(fields: { status: number; code: ProblemCode; detail?: string }) {
    super(`API error ${fields.status} ${fields.code}${fields.detail ? `: ${fields.detail}` : ""}`);
    this.name = "ApiError";
    this.status = fields.status;
    this.code = fields.code;
    this.detail = fields.detail;
  }
}

export interface ApiClient {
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
  });
};

export function createApiClient(fetchImpl: typeof fetch, baseUrl = ""): ApiClient {
  async function request<T>(
    path: string,
    query: Record<string, string | number | undefined>,
    schema: ZodType<T>,
  ): Promise<T> {
    const response = await fetchImpl(`${baseUrl}${API_PREFIX}${path}?${toQueryString(query)}`);
    if (!response.ok) throw await readApiError(response);
    return schema.parse(await response.json());
  }

  return {
    getBars: ({ symbol, tf, to, limit }) =>
      request("/bars", { symbol, tf, to, limit }, barsResponseSchema),
    searchInstruments: ({ q, limit }) =>
      request("/instruments", { q, limit }, instrumentsResponseSchema),
  };
}

import type { Me } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render } from "@testing-library/react";
import { vi } from "vitest";
import { ApiError, type ApiClient, type HttpMethod, type SendOptions } from "../api/client";
import { ApiProvider } from "../api/context";
import { createAppRouter } from "../router";

type SendHandler = (options: SendOptions | undefined) => unknown;

export interface FakeRoute {
  readonly method: HttpMethod;
  readonly path: string;
  readonly handler: SendHandler;
}

/** A handler may return the response body or an Error (e.g. `problem(...)`) to make the call reject. */
export const route = (method: HttpMethod, path: string, handler: SendHandler): FakeRoute => ({ method, path, handler });

export const SAMPLE_ME: Me = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "an@example.com",
  nickname: "an",
  role: "user",
  emailVerified: true,
};

const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_GONE = 410;
const HTTP_PRECONDITION_FAILED = 412;
const HTTP_UNPROCESSABLE = 422;
const HTTP_TOO_MANY_REQUESTS = 429;

const STATUS_BY_CODE: Partial<Record<ApiError["code"], number>> = {
  UNAUTHENTICATED: HTTP_UNAUTHORIZED,
  PASSWORD_TOO_COMMON: HTTP_UNPROCESSABLE,
  LOGIN_LOCKED: HTTP_TOO_MANY_REQUESTS,
  NICKNAME_CHANGE_TOO_SOON: HTTP_TOO_MANY_REQUESTS,
  TOKEN_USED: HTTP_GONE,
  INVALID_PASSWORD: HTTP_FORBIDDEN,
  NOT_FOUND: HTTP_NOT_FOUND,
  WATCHLIST_VERSION_CONFLICT: HTTP_PRECONDITION_FAILED,
  SCREEN_LIMIT_REACHED: HTTP_CONFLICT,
  SCREEN_NAME_TAKEN: HTTP_CONFLICT,
  SCREEN_QUERY_INVALID: HTTP_UNPROCESSABLE,
};

export const problem = (code: ApiError["code"]) =>
  new ApiError({ status: STATUS_BY_CODE[code] ?? HTTP_BAD_REQUEST, code });

export function createFakeClient(routes: readonly FakeRoute[], getBars: ApiClient["getBars"] = vi.fn()) {
  const send = vi.fn(async (method: HttpMethod, path: string, options?: SendOptions) => {
    const match = routes.find((candidate) => candidate.method === method && candidate.path === path);
    if (!match) throw problem("NOT_FOUND");
    const result = match.handler(options);
    if (result instanceof Error) throw result;
    return result;
  });
  const sendBlob = vi.fn(async (method: HttpMethod, path: string, options?: SendOptions) => {
    const result = await send(method, path, options);
    if (typeof result === "string") {
      return { blob: new Blob([result], { type: "text/csv;charset=utf-8" }), filename: "screener.csv" };
    }
    return result as { readonly blob: Blob; readonly filename: string | null };
  });
  const client: ApiClient = { send, sendBlob, getBars, searchInstruments: vi.fn() };
  return { client, send, sendBlob };
}

// Radix Checkbox measures its hidden input with ResizeObserver, which jsdom lacks.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

export function renderApp(url: string, routes: readonly FakeRoute[], getBars?: ApiClient["getBars"]) {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  const fake = createFakeClient(routes, getBars);
  const router = createAppRouter({ history: createMemoryHistory({ initialEntries: [url] }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { ...fake, router, queryClient };
}

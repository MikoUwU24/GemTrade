import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderResult } from "@testing-library/react";
import type { ReactNode } from "react";
import { ApiProvider } from "../../../api/context";
import { createFakeClient, type FakeRoute } from "../../../auth/test-utils";

/** Renders a tab with a fake API and a fresh query cache (no router: tabs use plain links). */
export function renderWithApi(ui: ReactNode, routes: readonly FakeRoute[]): RenderResult & ReturnType<typeof createFakeClient> {
  const fake = createFakeClient(routes);
  const view = render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>
    </ApiProvider>,
  );
  return { ...fake, ...view };
}

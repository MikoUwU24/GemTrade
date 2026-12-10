import type { NewsListResponse } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiProvider } from "../../api/context";
import { createFakeClient, route } from "../../auth/test-utils";
import { RelatedNews } from "./RelatedNews";

const NOW = new Date("2030-03-08T10:45:00+07:00");
const PATH = "/news?region=vn&symbol=FPT&limit=5";
const fixedNow = () => NOW;

function RelatedFpt() {
  return <RelatedNews symbol="FPT" now={fixedNow} />;
}

function renderRelated(response: NewsListResponse) {
  const fake = createFakeClient([route("GET", PATH, () => response)]);
  const rootRoute = createRootRoute({ component: RelatedFpt });
  const newsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/news" });
  const symbolRoute = createRoute({ getParentRoute: () => rootRoute, path: "/symbol/$symbol" });
  const router = createRouter({ routeTree: rootRoute.addChildren([newsRoute, symbolRoute]), history: createMemoryHistory({ initialEntries: ["/"] }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return fake;
}

afterEach(() => {
  cleanup();
});

describe("RelatedNews (F-29 on the symbol page)", () => {
  it("lists the symbol's news with a link to all of it", async () => {
    renderRelated({
      items: [
        {
          id: "1",
          source: { id: "vnexpress-kinh-doanh", name: "VnExpress" },
          region: "vn",
          url: "https://news.test/fpt",
          title: "FPT mở rộng thị trường (tin mẫu)",
          summary: "",
          language: "vi",
          publishedAt: "2030-03-08T03:00:00.000Z",
          symbols: ["FPT"],
        },
      ],
      nextCursor: null,
    });

    expect(await screen.findByRole("heading", { name: "Tin liên quan FPT" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Tất cả tin FPT →" }).getAttribute("href")).toBe("/news?symbol=FPT");
  });

  it("renders nothing when the symbol has no news", async () => {
    const fake = renderRelated({ items: [], nextCursor: null });
    await waitFor(() => expect(fake.send).toHaveBeenCalledWith("GET", PATH));
    expect(screen.queryByRole("heading", { name: "Tin liên quan FPT" })).toBeNull();
  });
});

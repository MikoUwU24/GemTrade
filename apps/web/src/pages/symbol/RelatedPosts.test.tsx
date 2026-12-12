import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "../../api/context";
import { createFakeClient, route } from "../../auth/test-utils";
import { summary } from "../blog/test-fixtures";
import { RelatedPosts } from "./RelatedPosts";

function renderRelated(items: unknown[]) {
  const fake = createFakeClient([route("GET", "/blog/posts?symbol=FPT&limit=5", () => ({ items, nextCursor: null }))]);
  const rootRoute = createRootRoute({ component: () => <RelatedPosts symbol="FPT" /> });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() });
  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return fake;
}

afterEach(cleanup);

describe("RelatedPosts (F-30)", () => {
  it("lists up to 5 posts tagged with the symbol", async () => {
    renderRelated([summary("1", { symbols: ["FPT"] })]);
    const link = await screen.findByRole("link", { name: "Bài mẫu 1" });
    expect(link.getAttribute("href")).toBe("/blog/bai-mau-1");
    expect(screen.getByRole("heading", { name: "Bài viết liên quan FPT" })).toBeTruthy();
  });

  it("renders nothing when no post mentions the symbol", async () => {
    const { send } = renderRelated([]);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(screen.queryByRole("heading")).toBeNull();
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiProvider } from "../../api/context";
import { createFakeClient, route } from "../../auth/test-utils";
import { summary } from "../blog/test-fixtures";
import { HomeBlogBlock } from "./HomeBlogBlock";

const LATEST_PATH = "/blog/posts?limit=3";

function renderBlock(items: unknown[]) {
  const fake = createFakeClient([route("GET", LATEST_PATH, () => ({ items, nextCursor: null }))]);
  const rootRoute = createRootRoute({ component: () => <HomeBlogBlock /> });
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

describe("HomeBlogBlock (F-22 §17.3, F-30, BR-119)", () => {
  it("lists the latest posts with a link to the blog", async () => {
    renderBlock([summary("1"), summary("2")]);
    expect((await screen.findByRole("link", { name: "Bài mẫu 1" })).getAttribute("href")).toBe("/blog/bai-mau-1");
    expect(screen.getByRole("heading", { name: "Bài viết mới" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Xem blog →" }).getAttribute("href")).toBe("/blog");
  });

  it("stays hidden while there is no post", async () => {
    const fake = renderBlock([]);
    await waitFor(() => expect(fake.send).toHaveBeenCalledWith("GET", LATEST_PATH));
    expect(screen.queryByRole("heading")).toBeNull();
  });
});

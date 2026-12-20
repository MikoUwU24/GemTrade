import type { NewsItem } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiProvider } from "../api/context";
import { createFakeClient, route, type FakeRoute } from "../auth/test-utils";
import { NewsDigest } from "./NewsDigest";

const REGION_PATH = "/news?region=eu&limit=10";
const SYMBOL_PATH = "/news?region=eu&symbol=VOD.L&limit=10";
const REGION_CAPTION = "Tin khu vực";

function newsItem(title: string, symbols: string[]): NewsItem {
  return {
    id: title,
    source: { id: "euronews-business", name: "Euronews" },
    region: "eu",
    url: "https://news.test/1",
    title,
    summary: "",
    language: "en",
    publishedAt: "2030-03-08T03:00:00.000Z",
    symbols,
  };
}

const newsRoute = (path: string, items: readonly NewsItem[]) => route("GET", path, () => ({ items, nextCursor: null }));

function renderDigest(routes: readonly FakeRoute[], symbol?: string) {
  const rootRoute = createRootRoute({ component: () => <NewsDigest region="eu" symbol={symbol} /> });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() });
  render(
    <ApiProvider client={createFakeClient(routes).client}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        {/* A bare router: the digest only needs link context, not the app's routes. */}
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </ApiProvider>,
  );
}

afterEach(cleanup);

describe("NewsDigest (BR-163)", () => {
  it("shows the symbol's own news without the region caption", async () => {
    renderDigest([newsRoute(SYMBOL_PATH, [newsItem("Vodafone beats", ["VOD.L"])]), newsRoute(REGION_PATH, [])], "VOD.L");
    expect(await screen.findByText("Vodafone beats")).toBeTruthy();
    expect(screen.queryByText(REGION_CAPTION)).toBeNull();
  });

  it("RFS10 falls back to the region with a caption when the symbol has no news", async () => {
    renderDigest([newsRoute(SYMBOL_PATH, []), newsRoute(REGION_PATH, [newsItem("ECB holds rates", [])])], "VOD.L");
    expect(await screen.findByText("ECB holds rates")).toBeTruthy();
    expect(screen.getByText(REGION_CAPTION)).toBeTruthy();
  });

  it("says when the region has no news source", async () => {
    renderDigest([newsRoute(REGION_PATH, [])]);
    expect(await screen.findByText("Chưa có nguồn tin cho khu vực này")).toBeTruthy();
    expect(screen.queryByText(REGION_CAPTION)).toBeNull();
  });
});

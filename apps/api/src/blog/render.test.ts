import { describe, expect, it } from "vitest";

import { renderPostHtml } from "./render.js";

const IMG = "/api/v1/blog/images/7d1f0b2e-1111-4a4a-9a9a-000000000001";

describe("renderPostHtml (R9, RF3)", () => {
  it("renders GFM tables and demotes h1", () => {
    const html = renderPostHtml("# Tiêu đề\n\n| a | b |\n|---|---|\n| 1 | 2 |");
    expect(html).toContain("<h2>Tiêu đề</h2>");
    expect(html).toContain("<table>");
  });

  it.each([
    ["<script>alert(1)</script>", "<script"],
    ['<img src="x" onerror="alert(1)">', "onerror"],
    ["[x](javascript:alert(1))", "javascript:"],
    ["![x](https://evil.test/a.png)", "evil.test"],
    [`<img src="${IMG}" onerror="alert(1)">`, "onerror"],
  ])("strips %s", (input, banned) => {
    expect(renderPostHtml(input)).not.toContain(banned);
  });

  it("keeps our image path and marks external links", () => {
    const html = renderPostHtml(`![bìa](${IMG})\n\n[nguồn](https://example.com)`);
    expect(html).toContain(`src="${IMG}"`);
    expect(html).toMatch(/<a href="https:\/\/example.com" rel="noopener noreferrer nofollow" target="_blank">/);
  });

  it("keeps a relative link without forcing a new tab", () => {
    const html = renderPostHtml("[luật](/learn#t2)");
    expect(html).toContain('<a href="/learn#t2">');
  });
});

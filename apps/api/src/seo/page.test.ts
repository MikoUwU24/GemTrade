import type { NewsItem } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { escapeHtml } from "./escape.js";
import { isUsableIndexTemplate, renderPublicPage, snapshotHtml } from "./page.js";

const TEMPLATE = `<!doctype html><html><head><title>GemTrade</title><script>/* theme */</script></head>
<body><div id="root"></div><script type="module" src="/assets/index.js"></script></body></html>`;
const ORIGIN = "https://gemtrade.test";

function news(title: string, url = "https://news.test/a"): NewsItem {
  return {
    id: "1",
    source: { id: "s", name: "Nguồn <A>" },
    region: "vn",
    url,
    title,
    summary: "",
    language: "vi",
    publishedAt: "2030-03-08T03:00:00.000Z",
    symbols: [],
  };
}

function countScripts(html: string): number {
  return html.split("<script").length - 1;
}

describe("escapeHtml", () => {
  it("escapes the five HTML-special characters", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });
});

describe("renderPublicPage (BR-159, R1)", () => {
  it("replaces the title, adds Open Graph tags and a canonical link", () => {
    const html = renderPublicPage({ indexHtml: TEMPLATE, page: "news", origin: ORIGIN, snapshot: "<main></main>" });
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html).toContain("<title>Tin tức thị trường — GemTrade</title>");
    expect(html).toContain(`<link rel="canonical" href="${ORIGIN}/news" />`);
    expect(html).toContain('<meta property="og:title" content="Tin tức thị trường — GemTrade" />');
    expect(html).toContain(`<meta property="og:image" content="${ORIGIN}/og-image.png" />`);
    expect(html).toContain('<div id="root"><main></main></div>');
  });

  it("keeps a hostile headline as text: no extra script, no broken attribute (RF5)", () => {
    const hostile = news('<script>alert(1)</script>"><img src=x onerror=alert(2)>', 'https://news.test/"><script>x</script>');
    const html = renderPublicPage({
      indexHtml: TEMPLATE,
      page: "home",
      origin: ORIGIN,
      snapshot: snapshotHtml({ page: "home", news: [hostile] }),
    });
    expect(countScripts(html)).toBe(countScripts(TEMPLATE));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Nguồn &lt;A&gt;");
  });

  it("treats $ sequences in a headline literally", () => {
    const html = renderPublicPage({
      indexHtml: TEMPLATE,
      page: "home",
      origin: ORIGIN,
      snapshot: snapshotHtml({ page: "home", news: [news("Lãi $& và $1")] }),
    });
    expect(html).toContain("Lãi $&amp; và $1");
  });

  it("recognises a usable template", () => {
    expect(isUsableIndexTemplate(TEMPLATE)).toBe(true);
    expect(isUsableIndexTemplate("<html><body></body></html>")).toBe(false);
  });
});

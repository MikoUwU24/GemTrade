import type { NewsItem } from "@gemtrade/contracts";

import { escapeHtml } from "./escape.js";

export const PUBLIC_PAGES = ["home", "news", "market"] as const;
export type PublicPage = (typeof PUBLIC_PAGES)[number];

interface PageHead {
  readonly title: string;
  readonly description: string;
  readonly path: string;
}

/** BR-159: title, description and share image of each public page. */
const PAGE_HEADS: Readonly<Record<PublicPage, PageHead>> = {
  home: {
    title: "GemTrade — Toàn cảnh thị trường chứng khoán Việt Nam",
    description:
      "Chỉ số, bản đồ nhiệt, cổ phiếu nổi bật và tin tức thị trường Việt Nam. Luyện giao dịch chứng khoán với tiền ảo trên dữ liệu thật.",
    path: "/",
  },
  news: {
    title: "Tin tức thị trường — GemTrade",
    description: "Tin chứng khoán và kinh doanh mới nhất từ các báo tài chính Việt Nam, gắn theo mã cổ phiếu.",
    path: "/news",
  },
  market: {
    title: "Toàn cảnh thị trường — GemTrade",
    description: "Độ rộng thị trường, top cổ phiếu tăng giảm, khối lượng đột biến và bản đồ nhiệt theo ngành.",
    path: "/market",
  },
};

const OG_IMAGE_PATH = "/og-image.png";
const TITLE_TAG = /<title>[\s\S]*?<\/title>/;
const ROOT_DIV = '<div id="root"></div>';

/** The built index.html must have one <title> and an empty #root, or the page route cannot work. */
export function isUsableIndexTemplate(indexHtml: string): boolean {
  return TITLE_TAG.test(indexHtml) && indexHtml.includes(ROOT_DIV);
}

function headTags(head: PageHead, origin: string): string {
  const url = `${origin}${head.path}`;
  const title = escapeHtml(head.title);
  const description = escapeHtml(head.description);
  return [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    `<link rel="canonical" href="${escapeHtml(url)}" />`,
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="GemTrade" />',
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${escapeHtml(url)}" />`,
    `<meta property="og:image" content="${escapeHtml(`${origin}${OG_IMAGE_PATH}`)}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
  ].join("\n    ");
}

/** Text a crawler can read without JavaScript; React replaces it when the SPA mounts. */
export function snapshotHtml(input: { readonly page: PublicPage; readonly news: readonly NewsItem[] }): string {
  const head = PAGE_HEADS[input.page];
  const items = input.news
    .map(
      (news) =>
        `<li><a href="${escapeHtml(news.url)}" rel="noopener nofollow">${escapeHtml(news.title)}</a> — ${escapeHtml(news.source.name)}</li>`,
    )
    .join("");
  const list = items === "" ? "" : `<h2>Tin mới</h2><ul>${items}</ul>`;
  return `<main><h1>${escapeHtml(head.title)}</h1><p>${escapeHtml(head.description)}</p>${list}</main>`;
}

export function renderPublicPage(input: {
  readonly indexHtml: string;
  readonly page: PublicPage;
  readonly origin: string;
  readonly snapshot: string;
}): string {
  const head = headTags(PAGE_HEADS[input.page], input.origin);
  return input.indexHtml
    .replace(TITLE_TAG, () => head)
    .replace(ROOT_DIV, () => `<div id="root">${input.snapshot}</div>`);
}

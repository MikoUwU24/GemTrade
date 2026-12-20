import { BLOG_MARKET_VIEW_DISCLAIMER, type BlogPostPublic, type BlogPostSummary } from "@gemtrade/contracts";

const UUID_TAIL_LENGTH = 12;
export const QUOTES_PATH = "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX";

export function summary(id: string, overrides: Partial<BlogPostSummary> = {}): BlogPostSummary {
  return {
    id: `00000000-0000-4000-8000-${id.padStart(UUID_TAIL_LENGTH, "0")}`,
    title: `Bài mẫu ${id}`,
    slug: `bai-mau-${id}`,
    summary: `Tóm tắt ${id}`,
    category: "guide",
    symbols: [],
    publishedAt: "2030-03-08T03:00:00.000Z",
    cover: null,
    kind: "official",
    author: { displayName: "Biên tập" },
    contentUpdatedAt: null,
    likeCount: 0,
    commentCount: 0,
    ...overrides,
  };
}

export function marketView(): BlogPostPublic {
  return {
    ...summary("7", { category: "market_view", symbols: ["FPT"], contentUpdatedAt: "2030-03-10T02:00:00.000Z" }),
    html: "<h2>Nhận định</h2><p>Thân bài <strong>đậm</strong></p>",
    disclaimer: BLOG_MARKET_VIEW_DISCLAIMER,
  };
}

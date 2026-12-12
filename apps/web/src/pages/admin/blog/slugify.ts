import { BLOG_SLUG_MAX } from "@gemtrade/contracts";

/** Vietnamese title to a URL slug: diacritics stripped, đ/Đ to d, words joined by single hyphens. */
export function slugify(title: string): string {
  return title
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .replaceAll(/[đĐ]/g, "d")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, BLOG_SLUG_MAX)
    .replace(/-+$/, "");
}

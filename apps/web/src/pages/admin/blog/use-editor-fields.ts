import type { BlogCategory, BlogPostAdmin, BlogPostCreate } from "@gemtrade/contracts";
import { useCallback, useState } from "react";
import { isoToVnLocal } from "../../../lib/vn-date";
import { slugify } from "./slugify";

export interface EditorFields {
  readonly title: string;
  readonly slug: string;
  readonly slugEdited: boolean;
  readonly summary: string;
  readonly category: BlogCategory;
  readonly symbolsText: string;
  readonly bodyMd: string;
  readonly coverImageId: string | null;
  readonly publishAtLocal: string;
}

function initialFields(post: BlogPostAdmin | null): EditorFields {
  if (post === null) {
    return { title: "", slug: "", slugEdited: false, summary: "", category: "guide", symbolsText: "", bodyMd: "", coverImageId: null, publishAtLocal: "" };
  }
  return {
    title: post.title,
    slug: post.slug,
    slugEdited: true,
    summary: post.summary,
    category: post.category,
    symbolsText: post.symbols.join(", "),
    bodyMd: post.bodyMd,
    coverImageId: post.coverImageId,
    publishAtLocal: post.publishAt === null ? "" : isoToVnLocal(post.publishAt),
  };
}

export function toPostFields(fields: EditorFields): BlogPostCreate {
  return {
    title: fields.title,
    slug: fields.slug,
    summary: fields.summary,
    category: fields.category,
    symbols: fields.symbolsText.split(",").map((symbol) => symbol.trim().toUpperCase()).filter((symbol) => symbol.length > 0),
    bodyMd: fields.bodyMd,
    coverImageId: fields.coverImageId,
  };
}

/** Editor state; the slug follows the title until the admin edits the slug by hand. */
export function useEditorFields(post: BlogPostAdmin | null) {
  const [fields, setFields] = useState(() => initialFields(post));
  const change = useCallback((patch: Partial<EditorFields>) => setFields((previous) => ({ ...previous, ...patch })), []);
  const changeTitle = useCallback(
    (title: string) => setFields((previous) => ({ ...previous, title, ...(previous.slugEdited ? {} : { slug: slugify(title) }) })),
    [],
  );
  const changeSlug = useCallback((slug: string) => setFields((previous) => ({ ...previous, slug, slugEdited: true })), []);
  const appendToBody = useCallback(
    (markdown: string) => setFields((previous) => ({ ...previous, bodyMd: previous.bodyMd === "" ? markdown : `${previous.bodyMd}\n\n${markdown}` })),
    [],
  );
  return { fields, change, changeTitle, changeSlug, appendToBody };
}

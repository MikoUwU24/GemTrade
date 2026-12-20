import { marked } from "marked";
import sanitizeHtml from "sanitize-html";

const IMAGE_PATH = /^\/api\/v1\/blog\/images\/[0-9a-f-]{36}$/;
const EXTERNAL_LINK = /^https?:\/\//i;

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    "p", "h2", "h3", "h4", "ul", "ol", "li", "blockquote", "pre", "code", "em", "strong",
    "a", "img", "table", "thead", "tbody", "tr", "th", "td", "hr", "br",
  ],
  allowedAttributes: { a: ["href", "rel", "target"], img: ["src", "alt"] },
  allowedSchemes: ["http", "https"],
  allowProtocolRelative: false,
  transformTags: {
    h1: "h2",
    a: (tagName, attribs) => {
      const external = EXTERNAL_LINK.test(attribs["href"] ?? "");
      return {
        tagName,
        attribs: external ? { ...attribs, rel: "noopener noreferrer nofollow", target: "_blank" } : attribs,
      };
    },
  },
  exclusiveFilter: (frame) => frame.tag === "img" && !IMAGE_PATH.test(frame.attribs["src"] ?? ""),
};

/** Markdown to safe HTML: the only XSS boundary for posts, shared by preview, post API and SEO page (spec R9). */
export function renderPostHtml(bodyMd: string): string {
  return sanitizeHtml(marked.parse(bodyMd, { async: false, gfm: true }), OPTIONS);
}

const COMMUNITY_OPTIONS: sanitizeHtml.IOptions = {
  ...OPTIONS,
  transformTags: {
    h1: "h2",
    a: (tagName, attribs) => ({
      tagName,
      attribs: EXTERNAL_LINK.test(attribs["href"] ?? "")
        ? { ...attribs, rel: "noopener noreferrer nofollow ugc", target: "_blank" }
        : attribs,
    }),
  },
};

/** The same allow-list for community posts; their external links are also marked as user content. */
export function renderCommunityHtml(bodyMd: string): string {
  return sanitizeHtml(marked.parse(bodyMd, { async: false, gfm: true }), COMMUNITY_OPTIONS);
}

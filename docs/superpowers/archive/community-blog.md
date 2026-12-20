# Community Blog (merged spec + plan)

**Status:** Built on `feat/community-blog` (from `main` `eceb4c6`), 2026-12-20; merged to `main` via PR #49 (merge `a85a9e7`). Extends `F-30` with posts, likes, comments, reports and moderation for users (`BR-155` rewritten, `BR-207…214` new). Verify names against `apps/api/src/blog/community/`, `packages/contracts/src/blog-community.ts`, `apps/worker/src/eod/purge-blog.ts` and `apps/web/src/pages/{blog,my-posts}/` before relying on them.

**Source files merged:**
- `docs/superpowers/specs/2026-12-20-community-blog-design.md` (approved by the owner 2026-12-20)
- `docs/superpowers/plans/2026-12-20-community-blog.md` (Tasks 1–5, rulings P1–P8)
- Business rules: `docs/business-spec.md` §0 and §17.11

## Scope & Goal

Any verified user writes posts that go public at once in a separate "Cộng đồng" tab. Readers like, comment and report. Five open reports hide a target until an admin decides; admins remove, restore and block writers.

Owner decisions: publish first and moderate afterwards, likes, comments, a separate tab. Non-goals held: followers, direct messages, feeds of friends, tags other than stock symbols, email or push for blog events, automatic content scanning.

## Decisions locked (final state)

| Topic | Final state |
|---|---|
| Storage | Same `blog_posts` table with `kind` `official`\|`community`, so rendering, images and SEO stay one path. Every admin editor query is limited to `official`. `GET /blog/posts` defaults to `official`: the home page and older callers are unchanged. |
| Visibility | One `publishedFilter` for every public read (list, post, symbol page, author page, SEO): due, `moderation = 'none'`, not soft-deleted, and the author of a community post has not deleted the account. A new public read path must use it. |
| Slug | Title slug plus 8 random hex digits, fixed at creation, so it can neither take an official slug nor break shared links after a rename. |
| Author identity (`BR-208`) | Only the nickname is public. Nicknames are not unique and can change, so author pages use `blog_authors.public_id`. |
| Author page URL (P1) | `/authors/$publicId`, not `/blog/authors/…` as the spec said: Caddy sends every `/blog/*` path to the SEO post route. |
| Quotas (P8) | Counted in SQL under a per-user advisory lock with the injected clock; the day is the Vietnam day. A slot is a **first** publish (`first_published_at`): unpublishing, deleting and republishing neither use nor return one. Deleted comments still count. |
| Unpublish (P3) | Back to draft; republishing keeps the first date, so a post cannot be bumped to the top. |
| Popular sort | Likes of the last 7 days, then date; at most 30 posts, no cursor. |
| Viewer state (P4) | The post response is cached publicly for 60 s, so "did I like it" is a separate `GET …/me`. That and comments are `private, no-store`. |
| Comments (`BR-210`) | Plain text, rendered as React text nodes. One reply level. A deleted or hidden comment keeps a placeholder only while it has visible replies. |
| Reports (`BR-211`) | One per user and target, unique in the database. The fifth **open** report hides; a restore settles the old reports, so hiding again takes five new ones. Reports on drafts answer 404, so they do not reveal them. |
| Moderated posts (P6) | Their author can only delete them. |
| Block (`BR-212`) | Stops new posts, edits, publishing and comments. Unpublishing and deleting stay allowed, and login and trading are untouched. |
| Notifications (`BR-213`, P7) | `blog_moderated`, `blog_comment`, `blog_reply` are in `IN_APP_ONLY_TYPES`: `planDeliveries` never sends them by email, Telegram or push. Comments coalesce to one unread notice per post. |
| Deletion (`BR-214`, P2, P5) | Reads stop at once through the filter. The nightly `purge-deleted-users` job then deletes the posts and blanks the comments of accounts deleted 7 days ago, deletes posts their authors removed 7 days ago, and drops images older than 7 days that no post uses. Official posts of a purged admin stay. |
| Image metadata | The browser redraws every community image (`reencodeImage`, longest side 1920 px) before upload, which drops EXIF including GPS. The API does not strip EXIF, because that needs an image library: a client that calls the API directly can still store it. |
| Links | Community HTML uses the same sanitizer, with `ugc` added to `rel`. Share buttons are plain links without third-party scripts. |

## Key gotchas

- An image of a removed post stays reachable by its direct URL, because the post row is kept with the moderation reason. It goes away when the author deletes the post and the purge runs.
- A hidden or removed post can stay visible for up to a minute in browser and proxy caches.
- `strpos(body_md, image id)` decides whether an inline image is used. An image referenced only by an unsaved editor text is safe for 7 days.
- The race tests use 8 parallel requests on purpose: with 2, the suite still passed without the advisory lock.
- Migration `20270701000001_community_blog.sql` is not applied to an existing dev DB: run `pnpm db:migrate` and revert `db/schema.sql`.

## Tests

- API: `apps/api/src/blog/community/community.db.test.ts`. One helper asks every public read path and the tests require them to agree after hiding, restoring and account deletion. Each of the lock, the moderation filter, notice coalescing and the draft guard was removed once to see a test fail.
- Worker: `apps/worker/src/eod/purge-blog.db.test.ts`. Contracts: `packages/contracts/src/{blog-community,slugify}.test.ts`.
- Web: `apps/web/src/pages/blog/community.test.tsx`, `apps/web/src/pages/my-posts/MyPostsPage.test.tsx`, `apps/web/src/pages/admin/blog/ReportsPanel.test.tsx`.
- E2E: `apps/web/e2e/community-blog.spec.ts` runs publish, guest read, like, comment, report, admin removal and 404, and checks in the database that an uploaded JPEG lost its EXIF segment.

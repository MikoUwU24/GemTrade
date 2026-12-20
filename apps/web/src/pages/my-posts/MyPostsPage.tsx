import type { CommunityPostState, MyBlogListResponse } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { messageForError } from "../../auth/error-messages";
import { formatVnDate } from "../../lib/vn-date";
import { MyPostEditor } from "./MyPostEditor";
import { useDeleteMyPost, useMyPost, useMyPostAction, useMyPosts } from "./use-my-posts";

type ListedPost = MyBlogListResponse["items"][number];
/** `session` gives every opening its own editor, so "Bài mới" always starts empty. */
interface OpenEditor {
  readonly id: string | null;
  readonly session: number;
}
const STATE_LABELS: Readonly<Record<CommunityPostState, string>> = {
  draft: "Nháp",
  published: "Đã đăng",
  auto_hidden: "Tạm ẩn, chờ xem xét",
  removed: "Đã bị gỡ",
};

interface RowActions {
  readonly onOpen: (id: string) => void;
  readonly onUnpublish: (id: string) => void;
  readonly onDelete: (id: string) => void;
}

function DeletePostButton({ id, title, onDelete }: Pick<RowActions, "onDelete"> & { readonly id: string; readonly title: string }) {
  const [isAsking, setIsAsking] = useState(false);
  const ask = useCallback(() => setIsAsking(true), []);
  const cancel = useCallback(() => setIsAsking(false), []);
  const confirm = useCallback(() => onDelete(id), [id, onDelete]);
  if (!isAsking) return <button type="button" onClick={ask} aria-label={`Xóa bài ${title}`} className="text-destructive">Xóa</button>;
  return (
    <span className="inline-flex gap-2">
      <button type="button" onClick={confirm} aria-label={`Xác nhận xóa bài ${title}`} className="font-medium text-destructive">Xóa hẳn?</button>
      <button type="button" onClick={cancel} className="text-muted-foreground">Hủy</button>
    </span>
  );
}

function PostRow({ post, actions }: { readonly post: ListedPost; readonly actions: RowActions }) {
  const { onOpen, onUnpublish, onDelete } = actions;
  const handleOpen = useCallback(() => onOpen(post.id), [onOpen, post.id]);
  const handleUnpublish = useCallback(() => onUnpublish(post.id), [onUnpublish, post.id]);
  const isLive = post.state === "published";
  // BR-212: the writer may only delete a post under moderation.
  const isEditable = isLive || post.state === "draft";
  return (
    <li className="flex flex-col gap-1 px-4 py-3 text-sm">
      <span className="flex flex-wrap items-baseline gap-2">
        {isLive ? <Link to="/blog/$slug" params={{ slug: post.slug }} className="font-semibold hover:underline">{post.title}</Link> : <span className="font-semibold">{post.title}</span>}
        <span className="rounded bg-accent px-1.5 text-xs">{STATE_LABELS[post.state]}</span>
      </span>
      {post.moderationReason && <span className="text-destructive">{`Lý do: ${post.moderationReason}`}</span>}
      <span className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        {post.publishedAt && <span>{formatVnDate(post.publishedAt)}</span>}
        <span>{`${String(post.likeCount)} thích · ${String(post.commentCount)} bình luận`}</span>
        {isEditable && <button type="button" onClick={handleOpen} aria-label={`Sửa bài ${post.title}`} className="text-primary">Sửa</button>}
        {isLive && <button type="button" onClick={handleUnpublish} aria-label={`Chuyển về nháp ${post.title}`} className="text-primary">Về nháp</button>}
        <DeletePostButton id={post.id} title={post.title} onDelete={onDelete} />
      </span>
    </li>
  );
}

function PostList({ items, actions }: { readonly items: readonly ListedPost[]; readonly actions: RowActions }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">Bạn chưa có bài viết.</p>;
  return (
    <ul aria-label="Bài của tôi" className="panel divide-y">
      {items.map((post) => <PostRow key={post.id} post={post} actions={actions} />)}
    </ul>
  );
}

function EditorPanel({ id, onPublished }: { readonly id: string | null; readonly onPublished: () => void }) {
  const post = useMyPost(id);
  if (id === null) return <MyPostEditor post={null} onPublished={onPublished} />;
  if (post.error) return <p role="alert" className="text-sm text-destructive">{messageForError(post.error)}</p>;
  if (post.data === undefined) return <p className="text-sm text-muted-foreground">Đang tải…</p>;
  return <MyPostEditor post={post.data} onPublished={onPublished} />;
}

function BlockedNotice({ reason }: { readonly reason: string | null }) {
  return (
    <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {`Bạn đang bị chặn viết bài và bình luận${reason === null ? "." : `: ${reason}`}`}
    </p>
  );
}

function useOpenEditor() {
  const [open, setOpen] = useState<OpenEditor | null>(null);
  const openEditor = useCallback((id: string | null) => setOpen((previous) => ({ id, session: (previous?.session ?? 0) + 1 })), []);
  const openNew = useCallback(() => openEditor(null), [openEditor]);
  const close = useCallback(() => setOpen(null), []);
  return { open, openEditor, openNew, close };
}

/** BR-207: the signed-in user's community posts and their editor. */
export function MyPostsPage() {
  const posts = useMyPosts();
  const remove = useDeleteMyPost();
  const act = useMyPostAction();
  const { open, openEditor, openNew, close } = useOpenEditor();
  const { mutate: deletePost } = remove;
  const { mutate: runAction } = act;
  const handleUnpublish = useCallback((id: string) => runAction({ id, action: "unpublish" }), [runAction]);
  const handleDelete = useCallback((id: string) => deletePost(id, { onSuccess: close }), [close, deletePost]);
  const handleMore = useCallback(() => void posts.fetchNextPage(), [posts]);
  const pages = posts.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  const blocked = pages.at(0)?.blocked ?? null;
  const error = posts.error ?? remove.error ?? act.error;
  const actions = { onOpen: openEditor, onUnpublish: handleUnpublish, onDelete: handleDelete };
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <div className="flex items-center gap-3">
        <h1 className="text-2xl font-semibold">Bài của tôi</h1>
        {posts.isSuccess && blocked === null && (
          <button type="button" onClick={openNew} className="ml-auto rounded bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground">Bài mới</button>
        )}
      </div>
      {blocked && <BlockedNotice reason={blocked.reason} />}
      {error && <p role="alert" className="text-sm text-destructive">{messageForError(error)}</p>}
      {open && blocked === null && <EditorPanel key={open.session} id={open.id} onPublished={close} />}
      {posts.isSuccess && <PostList items={items} actions={actions} />}
      {posts.hasNextPage && (
        <button type="button" onClick={handleMore} disabled={posts.isFetchingNextPage} className="self-center text-sm font-semibold text-primary">Xem thêm</button>
      )}
    </main>
  );
}

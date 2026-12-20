import { BLOG_STATES, type BlogPostAdmin, type BlogState } from "@gemtrade/contracts";
import { useCallback, useState, type ChangeEvent } from "react";
import { messageForError } from "../../../auth/error-messages";
import { useMe } from "../../../auth/use-me";
import { SegmentedTabs } from "../../../components/SegmentedTabs";
import { formatVnDate } from "../../../lib/vn-date";
import { CATEGORY_LABELS } from "../../blog/blog-labels";
import { BlogEditor } from "./BlogEditor";
import { ReportsPanel } from "./ReportsPanel";
import { useAdminPost, useAdminPosts, useDeleteDraft } from "./use-admin-blog";

type ListedPost = Omit<BlogPostAdmin, "bodyMd">;
const NEW_POST = "new";
type AdminTab = "posts" | "reports";
const ADMIN_TABS: readonly { readonly value: AdminTab; readonly label: string }[] = [
  { value: "posts", label: "Bài GemTrade" },
  { value: "reports", label: "Báo cáo" },
];
const STATE_LABELS: Readonly<Record<BlogState, string>> = { draft: "Nháp", scheduled: "Đã lên lịch", published: "Đã đăng", hidden: "Đã ẩn" };

function DeleteDraftButton({ title, onConfirm }: { readonly title: string; readonly onConfirm: () => void }) {
  const [isAsking, setIsAsking] = useState(false);
  const ask = useCallback(() => setIsAsking(true), []);
  const cancel = useCallback(() => setIsAsking(false), []);
  if (!isAsking) {
    return <button type="button" onClick={ask} aria-label={`Xóa nháp ${title}`} className="text-destructive">Xóa</button>;
  }
  return (
    <span className="inline-flex gap-2">
      <button type="button" onClick={onConfirm} aria-label={`Xác nhận xóa nháp ${title}`} className="font-medium text-destructive">Xóa hẳn?</button>
      <button type="button" onClick={cancel} aria-label={`Hủy xóa nháp ${title}`} className="text-muted-foreground">Hủy</button>
    </span>
  );
}

function PostRow({ post, onOpen, onDelete }: { readonly post: ListedPost; readonly onOpen: (id: string) => void; readonly onDelete: (id: string) => void }) {
  const handleOpen = useCallback(() => onOpen(post.id), [onOpen, post.id]);
  const handleDelete = useCallback(() => onDelete(post.id), [onDelete, post.id]);
  return (
    <tr className="border-t">
      <td className="px-2 py-1.5">
        <button type="button" onClick={handleOpen} className="text-left font-medium hover:underline">{post.title}</button>
      </td>
      <td className="px-2 py-1.5">{CATEGORY_LABELS[post.category]}</td>
      <td className="px-2 py-1.5"><span className="rounded bg-accent px-1.5 py-0.5 text-xs">{STATE_LABELS[post.state]}</span></td>
      <td className="px-2 py-1.5 tabular-nums">{post.publishAt === null ? "—" : formatVnDate(post.publishAt)}</td>
      <td className="px-2 py-1.5">
        {post.state === "draft" && <DeleteDraftButton title={post.title} onConfirm={handleDelete} />}
      </td>
    </tr>
  );
}

function EditorPanel({ openId, onSaved }: { readonly openId: string; readonly onSaved: (post: BlogPostAdmin) => void }) {
  const post = useAdminPost(openId === NEW_POST ? null : openId);
  if (openId === NEW_POST) return <BlogEditor key={NEW_POST} post={null} onSaved={onSaved} />;
  if (post.error) return <p role="alert" className="text-sm text-destructive">{messageForError(post.error)}</p>;
  return post.data ? <BlogEditor key={post.data.id} post={post.data} onSaved={onSaved} /> : <p className="text-sm text-muted-foreground">Đang tải…</p>;
}

function OfficialPosts() {
  const [state, setState] = useState<BlogState | undefined>();
  const [openId, setOpenId] = useState<string | null>(null);
  const posts = useAdminPosts(state);
  const remove = useDeleteDraft();
  const handleState = useCallback((event: ChangeEvent<HTMLSelectElement>) => {
    const value = event.target.value;
    setState(BLOG_STATES.find((candidate) => candidate === value));
  }, []);
  const handleNew = useCallback(() => setOpenId(NEW_POST), []);
  const handleDelete = useCallback((id: string) => remove.mutate(id), [remove]);
  const handleSaved = useCallback((post: BlogPostAdmin) => setOpenId(post.id), []);
  const error = posts.error ?? remove.error;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <select aria-label="Lọc trạng thái" value={state ?? ""} onChange={handleState} className="rounded border bg-background px-2 py-1 text-sm">
          <option value="">Tất cả</option>
          {BLOG_STATES.map((value) => <option key={value} value={value}>{STATE_LABELS[value]}</option>)}
        </select>
        <button type="button" onClick={handleNew} className="ml-auto rounded bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground">Bài mới</button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{messageForError(error)}</p>}
      <table className="panel w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr><th className="px-2 py-1.5">Tiêu đề</th><th className="px-2 py-1.5">Chuyên mục</th><th className="px-2 py-1.5">Trạng thái</th><th className="px-2 py-1.5">Ngày đăng</th><th className="px-2 py-1.5" /></tr>
        </thead>
        <tbody>
          {(posts.data?.items ?? []).map((post) => <PostRow key={post.id} post={post} onOpen={setOpenId} onDelete={handleDelete} />)}
        </tbody>
      </table>
      {openId !== null && <EditorPanel openId={openId} onSaved={handleSaved} />}
    </>
  );
}

function AdminBlogContent() {
  const [tab, setTab] = useState<AdminTab>("posts");
  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-4 p-4">
      <h1 className="text-2xl font-semibold">Quản lý blog</h1>
      <SegmentedTabs label="Khu vực quản lý" options={ADMIN_TABS} value={tab} onChange={setTab} />
      {tab === "posts" ? <OfficialPosts /> : <ReportsPanel />}
    </main>
  );
}

/** F-30 admin blog (same admin guard as /admin/news). */
export function AdminBlogPage() {
  const { me } = useMe();
  if (me?.role !== "admin") {
    return (
      <main className="mx-auto max-w-5xl p-4">
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">Không có quyền</p>
      </main>
    );
  }
  return <AdminBlogContent />;
}

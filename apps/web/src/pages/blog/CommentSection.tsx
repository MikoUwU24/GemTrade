import { COMMENT_MAX_LENGTH, type BlogComment, type BlogCommentReply } from "@gemtrade/contracts";
import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { messageForError } from "../../auth/error-messages";
import { useMe } from "../../auth/use-me";
import { formatVnDateTime } from "../../notifications/notification-text";
import { INPUT_CLASS } from "./editor-parts";
import { ReportButton } from "./ReportButton";
import { SignInLink } from "./SignInLink";
import { useChangeComment, useComments, type CommentChange } from "./use-community";

const PLACEHOLDERS = { deleted: "Bình luận đã xóa", hidden: "Bình luận đã bị ẩn" } as const;

interface CommentFormProperties {
  readonly label: string;
  readonly submitLabel: string;
  readonly initialBody?: string;
  readonly busy: boolean;
  /** `done` runs only after the server accepted the text, so a refused comment is not lost. */
  readonly onSubmit: (body: string, done: () => void) => void;
  readonly onCancel?: () => void;
}

function CommentForm({ label, submitLabel, initialBody = "", busy, onSubmit, onCancel }: CommentFormProperties) {
  const [body, setBody] = useState(initialBody);
  const handleChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => setBody(event.target.value), []);
  const handleSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      onSubmit(body, () => setBody(""));
    },
    [body, onSubmit],
  );
  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-2">
      <textarea aria-label={label} value={body} maxLength={COMMENT_MAX_LENGTH} rows={3} onChange={handleChange} className={INPUT_CLASS} />
      <div className="flex items-center gap-3 text-sm">
        <button type="submit" disabled={busy || body.trim() === ""} className="rounded bg-primary px-3 py-1.5 font-semibold text-primary-foreground disabled:opacity-50">
          {submitLabel}
        </button>
        {onCancel && <button type="button" onClick={onCancel} className="text-muted-foreground">Hủy</button>}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">{`${String(body.length)}/${String(COMMENT_MAX_LENGTH)}`}</span>
      </div>
    </form>
  );
}

interface CommentControls {
  readonly isSignedIn: boolean;
  readonly busy: boolean;
  readonly onChange: (change: CommentChange, done?: () => void) => void;
}

function DeleteCommentButton({ id, onChange }: Pick<CommentControls, "onChange"> & { readonly id: string }) {
  const [isAsking, setIsAsking] = useState(false);
  const ask = useCallback(() => setIsAsking(true), []);
  const confirm = useCallback(() => onChange({ kind: "delete", id }), [id, onChange]);
  if (isAsking) return <button type="button" onClick={confirm} className="font-medium text-destructive">Xóa hẳn?</button>;
  return <button type="button" onClick={ask} className="text-destructive">Xóa</button>;
}

function CommentMeta({ comment }: { readonly comment: BlogCommentReply }) {
  return (
    <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
      <span className="font-semibold text-foreground">{comment.authorName}</span>
      {comment.isPostAuthor && <span className="rounded bg-accent px-1">Tác giả</span>}
      <time dateTime={comment.createdAt}>{formatVnDateTime(comment.createdAt)}</time>
      {comment.editedAt && <span>đã sửa</span>}
    </p>
  );
}

function VisibleComment({ comment, controls }: { readonly comment: BlogCommentReply; readonly controls: CommentControls }) {
  const { isSignedIn, busy, onChange } = controls;
  const [isEditing, setIsEditing] = useState(false);
  const startEdit = useCallback(() => setIsEditing(true), []);
  const stopEdit = useCallback(() => setIsEditing(false), []);
  const handleEdit = useCallback((body: string) => onChange({ kind: "edit", id: comment.id, body }, stopEdit), [comment.id, onChange, stopEdit]);
  return (
    <>
      <CommentMeta comment={comment} />
      {isEditing ? (
        <CommentForm label="Sửa bình luận" submitLabel="Lưu" initialBody={comment.body ?? ""} busy={busy} onSubmit={handleEdit} onCancel={stopEdit} />
      ) : (
        <p className="text-sm break-words whitespace-pre-wrap">{comment.body}</p>
      )}
      <div className="flex gap-3 text-xs">
        {comment.canEdit && !isEditing && <button type="button" onClick={startEdit} className="hover:underline">Sửa</button>}
        {comment.canDelete && <DeleteCommentButton id={comment.id} onChange={onChange} />}
        {!comment.isMine && <ReportButton target="comment" id={comment.id} isSignedIn={isSignedIn} />}
      </div>
    </>
  );
}

function CommentBody({ comment, controls }: { readonly comment: BlogCommentReply; readonly controls: CommentControls }) {
  if (comment.status === "visible") return <VisibleComment comment={comment} controls={controls} />;
  return <p className="text-sm text-muted-foreground italic">{PLACEHOLDERS[comment.status]}</p>;
}

function CommentThread({ thread, controls }: { readonly thread: BlogComment; readonly controls: CommentControls }) {
  const { isSignedIn, busy, onChange } = controls;
  const [isReplying, setIsReplying] = useState(false);
  const startReply = useCallback(() => setIsReplying(true), []);
  const stopReply = useCallback(() => setIsReplying(false), []);
  const handleReply = useCallback((body: string) => onChange({ kind: "create", body, parentId: thread.id }, stopReply), [onChange, stopReply, thread.id]);
  return (
    <li className="flex flex-col gap-1.5 py-3">
      <CommentBody comment={thread} controls={controls} />
      {isSignedIn && thread.status === "visible" && !isReplying && (
        <button type="button" onClick={startReply} className="self-start text-xs font-semibold text-primary">Trả lời</button>
      )}
      {isReplying && <CommentForm label="Nội dung trả lời" submitLabel="Gửi trả lời" busy={busy} onSubmit={handleReply} onCancel={stopReply} />}
      {thread.replies.length > 0 && (
        <ul aria-label="Trả lời" className="ml-6 flex flex-col gap-3 border-l pl-3">
          {thread.replies.map((reply) => (
            <li key={reply.id} className="flex flex-col gap-1.5">
              <CommentBody comment={reply} controls={controls} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** BR-210: plain-text comments with one level of replies. Bodies are text nodes, never HTML. */
export function CommentSection({ slug }: { readonly slug: string }) {
  const { me } = useMe();
  const comments = useComments(slug);
  const change = useChangeComment(slug);
  const { mutate } = change;
  const handleChange = useCallback((next: CommentChange, done?: () => void) => mutate(next, { onSuccess: done }), [mutate]);
  const handleCreate = useCallback((body: string, done: () => void) => handleChange({ kind: "create", body, parentId: null }, done), [handleChange]);
  const handleMore = useCallback(() => void comments.fetchNextPage(), [comments]);
  const threads = comments.data?.pages.flatMap((page) => page.items) ?? [];
  const controls = { isSignedIn: me !== null, busy: change.isPending, onChange: handleChange };
  const error = change.error ?? comments.error;
  return (
    <section aria-labelledby="comments" className="flex flex-col gap-3">
      <h2 id="comments" className="text-lg font-semibold">Bình luận</h2>
      {error && <p role="alert" className="text-sm text-destructive">{messageForError(error)}</p>}
      {me === null ? (
        <p className="text-sm">
          <SignInLink className="font-semibold text-primary hover:underline">Đăng nhập</SignInLink> để bình luận.
        </p>
      ) : (
        <CommentForm label="Viết bình luận" submitLabel="Gửi" busy={change.isPending} onSubmit={handleCreate} />
      )}
      {comments.isSuccess && threads.length === 0 && <p className="text-sm text-muted-foreground">Chưa có bình luận.</p>}
      {threads.length > 0 && (
        <ul aria-label="Danh sách bình luận" className="divide-y">
          {threads.map((thread) => <CommentThread key={thread.id} thread={thread} controls={controls} />)}
        </ul>
      )}
      {comments.hasNextPage && (
        <button type="button" onClick={handleMore} disabled={comments.isFetchingNextPage} className="self-center text-sm font-semibold text-primary">
          Xem thêm bình luận
        </button>
      )}
    </section>
  );
}

import { BLOG_CATEGORIES, BLOG_IMAGE_MIME_TYPES, type BlogCategory, type BlogPostAdmin, type BlogPostUpdate } from "@gemtrade/contracts";
import { useCallback, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { messageForError } from "../../../auth/error-messages";
import { vnLocalToIso } from "../../../lib/vn-date";
import { useDebounced } from "../../../search/useDebounced";
import { CATEGORY_LABELS } from "../../blog/blog-labels";
import { toPostFields, useEditorFields, type EditorFields } from "./use-editor-fields";
import { useBlogPreview, useSavePost, useUploadImage } from "./use-admin-blog";

const PREVIEW_DEBOUNCE_MS = 400;

function preventSubmit(event: FormEvent) {
  event.preventDefault();
}
const ACCEPT = BLOG_IMAGE_MIME_TYPES.join(",");
const INPUT_CLASS = "rounded border bg-background px-2 py-1 text-sm";
type Action = NonNullable<BlogPostUpdate["action"]>;

function imageAlt(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, "").replaceAll(/[[\]]/g, "");
}

function TextInput({ label, value, onChange }: { readonly label: string; readonly value: string; readonly onChange: (value: string) => void }) {
  const handleChange = useCallback((event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value), [onChange]);
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <input value={value} onChange={handleChange} className={INPUT_CLASS} />
    </label>
  );
}

function ImageInput({ label, onFile }: { readonly label: string; readonly onFile: (file: File) => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (file !== undefined) onFile(file);
      // Cleared so choosing the same file again still fires a change.
      if (fileInput.current !== null) fileInput.current.value = "";
    },
    [onFile],
  );
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <input ref={fileInput} type="file" accept={ACCEPT} onChange={handleChange} className="text-sm" />
    </label>
  );
}

function ActionButtons({ state, onAction, busy }: { readonly state: BlogPostAdmin["state"] | null; readonly onAction: (action: Action) => void; readonly busy: boolean }) {
  const handleSave = useCallback(() => onAction("save"), [onAction]);
  const handleSchedule = useCallback(() => onAction("schedule"), [onAction]);
  const handlePublish = useCallback(() => onAction("publish_now"), [onAction]);
  const handleHide = useCallback(() => onAction("hide"), [onAction]);
  const handleDraft = useCallback(() => onAction("to_draft"), [onAction]);
  const live = state === "published" || state === "scheduled";
  const button = "rounded border px-3 py-1.5 text-sm font-semibold disabled:opacity-50";
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy} onClick={handleSave} className={button}>{state === null || state === "draft" ? "Lưu nháp" : "Lưu"}</button>
      <button type="button" disabled={busy} onClick={handleSchedule} className={button}>Lên lịch</button>
      <button type="button" disabled={busy} onClick={handlePublish} className={`${button} bg-primary text-primary-foreground`}>Đăng ngay</button>
      {live && <button type="button" disabled={busy} onClick={handleHide} className={button}>Ẩn</button>}
      {state === "hidden" && <button type="button" disabled={busy} onClick={handleDraft} className={button}>Về nháp</button>}
    </div>
  );
}

function MarkdownPane({ fields, onBody }: { readonly fields: EditorFields; readonly onBody: (bodyMd: string) => void }) {
  const bodyMd = useDebounced(fields.bodyMd, PREVIEW_DEBOUNCE_MS);
  const category = useDebounced(fields.category, PREVIEW_DEBOUNCE_MS);
  const preview = useBlogPreview({ bodyMd, category });
  const handleChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => onBody(event.target.value), [onBody]);
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <label className="flex flex-col gap-1 text-sm">
        Nội dung Markdown
        <textarea value={fields.bodyMd} onChange={handleChange} rows={20} className={`${INPUT_CLASS} font-mono`} />
      </label>
      <section aria-label="Xem trước" className="panel overflow-auto p-3">
        {/* The preview HTML is rendered and sanitized by the API with the same allow-list as published posts (R9). */}
        <div className="blog-body" dangerouslySetInnerHTML={{ __html: preview.data ?? "" }} />
      </section>
    </div>
  );
}

function MetaFields({ fields, change }: { readonly fields: EditorFields; readonly change: (patch: Partial<EditorFields>) => void }) {
  const handleSummary = useCallback((summary: string) => change({ summary }), [change]);
  const handleSymbols = useCallback((symbolsText: string) => change({ symbolsText }), [change]);
  const handleCategory = useCallback((event: ChangeEvent<HTMLSelectElement>) => change({ category: event.target.value as BlogCategory }), [change]);
  const handlePublishAt = useCallback((event: ChangeEvent<HTMLInputElement>) => change({ publishAtLocal: event.target.value }), [change]);
  return (
    <>
      <TextInput label="Tóm tắt" value={fields.summary} onChange={handleSummary} />
      <label className="flex flex-col gap-1 text-sm">
        Chuyên mục
        <select value={fields.category} onChange={handleCategory} className={INPUT_CLASS}>
          {BLOG_CATEGORIES.map((category) => <option key={category} value={category}>{CATEGORY_LABELS[category]}</option>)}
        </select>
      </label>
      <TextInput label="Mã liên quan (cách nhau bởi dấu phẩy)" value={fields.symbolsText} onChange={handleSymbols} />
      <label className="flex flex-col gap-1 text-sm">
        Lịch đăng (giờ Việt Nam)
        <input type="datetime-local" step={1} value={fields.publishAtLocal} onChange={handlePublishAt} className={INPUT_CLASS} />
      </label>
    </>
  );
}

/** F-30 admin editor: slug from title, debounced server preview, image uploads and publishing actions (BR-155, BR-157). */
export function BlogEditor({ post, onSaved }: { readonly post: BlogPostAdmin | null; readonly onSaved: (post: BlogPostAdmin) => void }) {
  const { fields, change, changeTitle, changeSlug, appendToBody } = useEditorFields(post);
  const save = useSavePost();
  const upload = useUploadImage();
  const handleBody = useCallback((bodyMd: string) => change({ bodyMd }), [change]);
  const [missingSchedule, setMissingSchedule] = useState(false);
  const handleAction = useCallback(
    (action: Action) => {
      const publishAt = action === "schedule" ? vnLocalToIso(fields.publishAtLocal) ?? undefined : undefined;
      // Checked here: a new post would otherwise be created as a draft before the schedule is refused.
      setMissingSchedule(action === "schedule" && publishAt === undefined);
      if (action === "schedule" && publishAt === undefined) return;
      save.mutate({ id: post?.id ?? null, fields: toPostFields(fields), action, ...(publishAt === undefined ? {} : { publishAt }) }, { onSuccess: onSaved });
    },
    [fields, onSaved, post?.id, save],
  );
  const handleInline = useCallback(
    (file: File) => upload.mutate(file, { onSuccess: (image) => appendToBody(`![${imageAlt(file.name)}](${image.url})`) }),
    [appendToBody, upload],
  );
  const handleCover = useCallback((file: File) => upload.mutate(file, { onSuccess: (image) => change({ coverImageId: image.id }) }), [change, upload]);
  const handleClearCover = useCallback(() => change({ coverImageId: null }), [change]);
  const error = save.error ?? upload.error;
  return (
    <form className="flex flex-col gap-3" onSubmit={preventSubmit}>
      {error && <p role="alert" className="text-sm text-destructive">{messageForError(error)}</p>}
      {missingSchedule && <p role="alert" className="text-sm text-destructive">Chọn thời điểm đăng trước khi lên lịch.</p>}
      <TextInput label="Tiêu đề" value={fields.title} onChange={changeTitle} />
      <TextInput label="Đường dẫn" value={fields.slug} onChange={changeSlug} />
      <MetaFields fields={fields} change={change} />
      <div className="flex flex-wrap items-end gap-4">
        <ImageInput label="Ảnh bìa" onFile={handleCover} />
        {fields.coverImageId && (
          <span className="flex items-center gap-2 text-sm">
            <img src={`/api/v1/blog/images/${fields.coverImageId}`} alt="Ảnh bìa hiện tại" className="h-12 w-20 rounded object-cover" />
            <button type="button" onClick={handleClearCover} className="text-destructive">Bỏ ảnh bìa</button>
          </span>
        )}
        <ImageInput label="Chèn ảnh vào nội dung" onFile={handleInline} />
      </div>
      <MarkdownPane fields={fields} onBody={handleBody} />
      <ActionButtons state={post?.state ?? null} onAction={handleAction} busy={save.isPending || upload.isPending} />
    </form>
  );
}

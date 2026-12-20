import { COMMUNITY_CATEGORIES, COMMUNITY_POSTS_PER_DAY, type CommunityCategory, type MyBlogPost } from "@gemtrade/contracts";
import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { messageForError } from "../../auth/error-messages";
import { useDebounced } from "../../search/useDebounced";
import { CATEGORY_LABELS } from "../blog/blog-labels";
import { imageAlt, ImageInput, INPUT_CLASS, MarkdownPane, TextInput } from "../blog/editor-parts";
import {
  toMyPostBody,
  useMyPostAction,
  useMyPostFields,
  useMyPreview,
  useSaveMyPost,
  useUploadMyImage,
  type MyPostAction,
  type MyPostFields,
} from "./use-my-posts";

const PREVIEW_DEBOUNCE_MS = 400;
const BUTTON = "rounded border px-3 py-1.5 text-sm font-semibold disabled:opacity-50";

type ChangeFields = (patch: Partial<MyPostFields>) => void;

function preventSubmit(event: FormEvent) {
  event.preventDefault();
}

function MetaFields({ fields, change }: { readonly fields: MyPostFields; readonly change: ChangeFields }) {
  const handleTitle = useCallback((title: string) => change({ title }), [change]);
  const handleSummary = useCallback((summary: string) => change({ summary }), [change]);
  const handleSymbols = useCallback((symbolsText: string) => change({ symbolsText }), [change]);
  const handleCategory = useCallback((event: ChangeEvent<HTMLSelectElement>) => change({ category: event.target.value as CommunityCategory }), [change]);
  return (
    <>
      <TextInput label="Tiêu đề" value={fields.title} onChange={handleTitle} />
      <TextInput label="Tóm tắt" value={fields.summary} onChange={handleSummary} />
      <label className="flex flex-col gap-1 text-sm">
        Chuyên mục
        <select value={fields.category} onChange={handleCategory} className={INPUT_CLASS}>
          {COMMUNITY_CATEGORIES.map((category) => <option key={category} value={category}>{CATEGORY_LABELS[category]}</option>)}
        </select>
      </label>
      <TextInput label="Mã liên quan (cách nhau bởi dấu phẩy)" value={fields.symbolsText} onChange={handleSymbols} />
    </>
  );
}

interface ImageFieldsProperties {
  readonly coverImageId: string | null;
  readonly upload: ReturnType<typeof useUploadMyImage>;
  readonly change: ChangeFields;
  readonly appendToBody: (markdown: string) => void;
}

function ImageFields({ coverImageId, upload, change, appendToBody }: ImageFieldsProperties) {
  const { mutate } = upload;
  const handleInline = useCallback(
    (file: File) => mutate(file, { onSuccess: (image) => appendToBody(`![${imageAlt(file.name)}](${image.url})`) }),
    [appendToBody, mutate],
  );
  const handleCover = useCallback((file: File) => mutate(file, { onSuccess: (image) => change({ coverImageId: image.id }) }), [change, mutate]);
  const handleClearCover = useCallback(() => change({ coverImageId: null }), [change]);
  return (
    <div className="flex flex-wrap items-end gap-4">
      <ImageInput label="Ảnh bìa" onFile={handleCover} />
      {coverImageId && (
        <span className="flex items-center gap-2 text-sm">
          <img src={`/api/v1/blog/images/${coverImageId}`} alt="Ảnh bìa hiện tại" className="h-12 w-20 rounded object-cover" />
          <button type="button" onClick={handleClearCover} className="text-destructive">Bỏ ảnh bìa</button>
        </span>
      )}
      <ImageInput label="Chèn ảnh vào nội dung" onFile={handleInline} />
    </div>
  );
}

interface EditorProperties {
  readonly post: MyBlogPost | null;
  readonly onPublished: () => void;
}

/** BR-207 editor. The text is saved before the action runs, so a refused publish never loses it. */
export function MyPostEditor({ post, onPublished }: EditorProperties) {
  // A new post gets its id here, so the editor stays open with its text and any publish error.
  const [savedPost, setSavedPost] = useState(post);
  const { fields, change, appendToBody } = useMyPostFields(post);
  const save = useSaveMyPost();
  const act = useMyPostAction();
  const upload = useUploadMyImage();
  const preview = useMyPreview(useDebounced(fields.bodyMd, PREVIEW_DEBOUNCE_MS));
  const { mutate: saveFields } = save;
  const { mutate: runAction, reset: resetAction } = act;
  const submit = useCallback(
    (action: MyPostAction) => {
      resetAction();
      saveFields(
        { id: savedPost?.id ?? null, fields: toMyPostBody(fields) },
        {
          onSuccess: (saved) => {
            setSavedPost(saved);
            if (action !== "save") runAction({ id: saved.id, action }, { onSuccess: onPublished });
          },
        },
      );
    },
    [fields, onPublished, resetAction, runAction, saveFields, savedPost?.id],
  );
  const handleSave = useCallback(() => submit("save"), [submit]);
  const handlePublish = useCallback(() => submit("publish"), [submit]);
  const handleBody = useCallback((bodyMd: string) => change({ bodyMd }), [change]);
  const error = save.error ?? act.error ?? upload.error;
  const isBusy = save.isPending || act.isPending || upload.isPending;
  const isLive = savedPost?.state === "published";
  return (
    <form aria-label="Soạn bài" className="flex flex-col gap-3" onSubmit={preventSubmit}>
      {error && <p role="alert" className="text-sm text-destructive">{messageForError(error)}</p>}
      <MetaFields fields={fields} change={change} />
      <ImageFields coverImageId={fields.coverImageId} upload={upload} change={change} appendToBody={appendToBody} />
      <MarkdownPane bodyMd={fields.bodyMd} previewHtml={preview.data ?? ""} onBody={handleBody} />
      <p className="text-xs text-muted-foreground">
        {`Bài đăng công khai ngay với biệt danh của bạn, tối đa ${String(COMMUNITY_POSTS_PER_DAY)} bài mới mỗi ngày. Không đăng khuyến nghị mua bán.`}
      </p>
      {save.isSuccess && !act.isPending && <p role="status" className="text-sm text-muted-foreground">Đã lưu.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={isBusy} onClick={handleSave} className={BUTTON}>{isLive ? "Lưu thay đổi" : "Lưu nháp"}</button>
        {!isLive && <button type="button" disabled={isBusy} onClick={handlePublish} className={`${BUTTON} bg-primary text-primary-foreground`}>Đăng bài</button>}
      </div>
    </form>
  );
}

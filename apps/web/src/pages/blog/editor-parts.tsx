import { BLOG_IMAGE_MIME_TYPES } from "@gemtrade/contracts";
import { useCallback, useRef, type ChangeEvent } from "react";

const ACCEPT = BLOG_IMAGE_MIME_TYPES.join(",");
export const INPUT_CLASS = "rounded border bg-background px-2 py-1 text-sm";

export function imageAlt(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, "").replaceAll(/[[\]]/g, "");
}

export function TextInput({ label, value, onChange }: { readonly label: string; readonly value: string; readonly onChange: (value: string) => void }) {
  const handleChange = useCallback((event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value), [onChange]);
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <input value={value} onChange={handleChange} className={INPUT_CLASS} />
    </label>
  );
}

export function ImageInput({ label, onFile }: { readonly label: string; readonly onFile: (file: File) => void }) {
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

export function MarkdownPane({ bodyMd, previewHtml, onBody }: { readonly bodyMd: string; readonly previewHtml: string; readonly onBody: (bodyMd: string) => void }) {
  const handleChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => onBody(event.target.value), [onBody]);
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <label className="flex flex-col gap-1 text-sm">
        Nội dung Markdown
        <textarea value={bodyMd} onChange={handleChange} rows={20} className={`${INPUT_CLASS} font-mono`} />
      </label>
      <section aria-label="Xem trước" className="panel overflow-auto p-3">
        {/* The preview HTML is rendered and sanitized by the API with the same allow-list as published posts (R9). */}
        <div className="blog-body" dangerouslySetInnerHTML={{ __html: previewHtml }} />
      </section>
    </div>
  );
}

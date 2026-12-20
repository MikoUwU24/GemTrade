import { blogReportedListSchema, MODERATION_REASON_MAX, type BlogModeration, type BlogReportedItem, type BlogReportedList } from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState, type ChangeEvent } from "react";
import { useApi } from "../../../api/context";
import { messageForError } from "../../../auth/error-messages";
import { REPORT_REASON_LABELS } from "../../blog/blog-labels";
import { INPUT_CLASS } from "../../blog/editor-parts";

const REPORTS_KEY = ["admin", "blog", "reports"] as const;
const BUTTON = "rounded border px-2 py-1 text-xs font-semibold disabled:opacity-50";
const TARGET_LABELS = { post: "Bài viết", comment: "Bình luận" } as const;
const MODERATION_LABELS = { none: "Đang hiển thị", auto_hidden: "Tự động ẩn", removed: "Đã gỡ" } as const;

type AdminDecision =
  | { readonly kind: "moderate"; readonly decision: BlogModeration }
  | { readonly kind: "block"; readonly publicId: string; readonly reason: string }
  | { readonly kind: "unblock"; readonly publicId: string };

function useReports() {
  const api = useApi();
  return useQuery({
    queryKey: REPORTS_KEY,
    queryFn: async () => blogReportedListSchema.parse(await api.send("GET", "/admin/blog/reports")),
  });
}

function useDecide() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<void, Error, AdminDecision>({
    mutationFn: async (input) => {
      switch (input.kind) {
        case "moderate": {
          await api.send("POST", "/admin/blog/moderation", { body: input.decision });
          break;
        }
        case "block": {
          await api.send("PUT", `/admin/blog/authors/${input.publicId}/block`, { body: { reason: input.reason } });
          break;
        }
        case "unblock": {
          await api.send("DELETE", `/admin/blog/authors/${input.publicId}/block`);
          break;
        }
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: REPORTS_KEY }),
  });
}

interface DecisionProperties {
  readonly busy: boolean;
  readonly onDecide: (decision: AdminDecision) => void;
}

function ItemActions({ item, busy, onDecide }: DecisionProperties & { readonly item: BlogReportedItem }) {
  const { target, id, author } = item;
  const [reason, setReason] = useState("");
  const trimmed = reason.trim();
  const handleReason = useCallback((event: ChangeEvent<HTMLInputElement>) => setReason(event.target.value), []);
  const handleRemove = useCallback(() => onDecide({ kind: "moderate", decision: { target, id, action: "remove", reason: trimmed } }), [id, onDecide, target, trimmed]);
  const handleRestore = useCallback(() => onDecide({ kind: "moderate", decision: { target, id, action: "restore" } }), [id, onDecide, target]);
  const handleBlock = useCallback(() => {
    if (author !== null) onDecide({ kind: "block", publicId: author.publicId, reason: trimmed });
  }, [author, onDecide, trimmed]);
  const lacksReason = trimmed === "";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input aria-label={`Lý do xử lý ${item.postTitle}`} placeholder="Lý do (bắt buộc khi gỡ hoặc chặn)" value={reason} maxLength={MODERATION_REASON_MAX} onChange={handleReason} className={`${INPUT_CLASS} min-w-64 flex-1`} />
      {item.moderation !== "removed" && <button type="button" disabled={busy || lacksReason} onClick={handleRemove} className={`${BUTTON} text-destructive`}>Gỡ</button>}
      <button type="button" disabled={busy} onClick={handleRestore} className={BUTTON}>{item.moderation === "none" ? "Bỏ qua báo cáo" : "Khôi phục"}</button>
      {author !== null && !author.blocked && <button type="button" disabled={busy || lacksReason} onClick={handleBlock} className={`${BUTTON} text-destructive`}>Chặn người viết</button>}
    </div>
  );
}

function ReportedItem({ item, busy, onDecide }: DecisionProperties & { readonly item: BlogReportedItem }) {
  return (
    <li className="flex flex-col gap-2 px-4 py-3 text-sm">
      <p className="flex flex-wrap items-baseline gap-2">
        <span className="rounded bg-accent px-1.5 text-xs">{TARGET_LABELS[item.target]}</span>
        <span className="font-semibold">{item.postTitle}</span>
        <span className="text-xs text-muted-foreground">{`${MODERATION_LABELS[item.moderation]} · ${String(item.openReports)} báo cáo mở · ${item.author?.displayName ?? "tài khoản đã xóa"}`}</span>
      </p>
      <p className="break-words whitespace-pre-wrap">{item.excerpt}</p>
      {item.moderationReason && <p className="text-xs text-muted-foreground">{`Lý do đã gỡ: ${item.moderationReason}`}</p>}
      {item.reports.length > 0 && (
        <ul aria-label="Lý do báo cáo" className="list-disc pl-5 text-xs text-muted-foreground">
          {item.reports.map((report, index) => (
            <li key={`${report.createdAt}-${String(index)}`}>{`${REPORT_REASON_LABELS[report.reason]}${report.note === "" ? "" : `: ${report.note}`}`}</li>
          ))}
        </ul>
      )}
      <ItemActions item={item} busy={busy} onDecide={onDecide} />
    </li>
  );
}

function BlockedAuthor({ author, busy, onDecide }: DecisionProperties & { readonly author: BlogReportedList["blockedAuthors"][number] }) {
  const handleUnblock = useCallback(() => onDecide({ kind: "unblock", publicId: author.publicId }), [author.publicId, onDecide]);
  return (
    <li className="flex items-center gap-3 px-4 py-2 text-sm">
      <span className="font-semibold">{author.displayName}</span>
      <span className="text-muted-foreground">{author.reason}</span>
      <button type="button" disabled={busy} onClick={handleUnblock} aria-label={`Bỏ chặn ${author.displayName}`} className={`${BUTTON} ml-auto`}>Bỏ chặn</button>
    </li>
  );
}

/** BR-211, BR-212: reported community content and blocked writers. */
export function ReportsPanel() {
  const reports = useReports();
  const decide = useDecide();
  const { mutate } = decide;
  const handleDecide = useCallback((decision: AdminDecision) => mutate(decision), [mutate]);
  const error = decide.error ?? reports.error;
  const items = reports.data?.items ?? [];
  const blockedAuthors = reports.data?.blockedAuthors ?? [];
  return (
    <>
      {error && <p role="alert" className="text-sm text-destructive">{messageForError(error)}</p>}
      {reports.isSuccess && items.length === 0 && <p className="text-sm text-muted-foreground">Không có nội dung nào bị báo cáo.</p>}
      {items.length > 0 && (
        <ul aria-label="Nội dung bị báo cáo" className="panel divide-y">
          {items.map((item) => <ReportedItem key={`${item.target}-${item.id}`} item={item} busy={decide.isPending} onDecide={handleDecide} />)}
        </ul>
      )}
      {blockedAuthors.length > 0 && (
        <section aria-labelledby="blocked-authors" className="flex flex-col gap-2">
          <h2 id="blocked-authors" className="font-semibold">Người viết đang bị chặn</h2>
          <ul className="panel divide-y">
            {blockedAuthors.map((author) => <BlockedAuthor key={author.publicId} author={author} busy={decide.isPending} onDecide={handleDecide} />)}
          </ul>
        </section>
      )}
    </>
  );
}

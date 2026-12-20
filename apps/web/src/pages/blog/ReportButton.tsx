import { BLOG_REPORT_REASONS, MODERATION_REASON_MAX, type BlogReportCreate, type BlogReportReason } from "@gemtrade/contracts";
import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { messageForError } from "../../auth/error-messages";
import { REPORT_REASON_LABELS } from "./blog-labels";
import { INPUT_CLASS } from "./editor-parts";
import { SignInLink } from "./SignInLink";
import { useReport } from "./use-community";

type ReportTarget = Pick<BlogReportCreate, "target" | "id">;

function ReportForm({ target, id }: ReportTarget) {
  const report = useReport();
  const [reason, setReason] = useState<BlogReportReason>("spam");
  const [note, setNote] = useState("");
  const handleReason = useCallback((event: ChangeEvent<HTMLSelectElement>) => setReason(event.target.value as BlogReportReason), []);
  const handleNote = useCallback((event: ChangeEvent<HTMLInputElement>) => setNote(event.target.value), []);
  const { mutate } = report;
  const handleSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      mutate({ target, id, reason, note });
    },
    [id, mutate, note, reason, target],
  );
  if (report.isSuccess) return <p role="status" className="text-sm">Đã gửi báo cáo. Cảm ơn bạn.</p>;
  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3">
      {report.error && <p role="alert" className="text-sm text-destructive">{messageForError(report.error)}</p>}
      <label className="flex flex-col gap-1 text-sm">
        Lý do
        <select value={reason} onChange={handleReason} className={INPUT_CLASS}>
          {BLOG_REPORT_REASONS.map((value) => <option key={value} value={value}>{REPORT_REASON_LABELS[value]}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Ghi chú (không bắt buộc)
        <input value={note} maxLength={MODERATION_REASON_MAX} onChange={handleNote} className={INPUT_CLASS} />
      </label>
      <button type="submit" disabled={report.isPending} className="self-start rounded bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground disabled:opacity-50">
        Gửi báo cáo
      </button>
    </form>
  );
}

/** BR-211: reports a post or a comment; guests are sent to sign in first. */
export function ReportButton({ target, id, isSignedIn }: ReportTarget & { readonly isSignedIn: boolean }) {
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback(() => setIsOpen(true), []);
  const label = target === "post" ? "Báo cáo bài viết" : "Báo cáo";
  if (!isSignedIn) return <SignInLink className="text-muted-foreground hover:underline">{label}</SignInLink>;
  return (
    <>
      <button type="button" onClick={open} className="text-muted-foreground hover:underline">{label}</button>
      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{target === "post" ? "Báo cáo bài viết" : "Báo cáo bình luận"}</DialogTitle>
            <DialogDescription>Quản trị viên sẽ xem báo cáo. Tác giả không biết ai đã báo cáo.</DialogDescription>
          </DialogHeader>
          <ReportForm target={target} id={id} />
        </DialogContent>
      </Dialog>
    </>
  );
}

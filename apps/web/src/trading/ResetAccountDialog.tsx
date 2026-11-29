import type { AccountSummary } from "@gemtrade/contracts";
import { useCallback, useState } from "react";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { useToast } from "../components/Toaster";
import { formatNumber } from "../lib/format-number";
import { useResetAccount } from "./use-trading";

const RESET_DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Pinned format `dd/MM/yyyy HH:mm` in Vietnam time, whatever the browser's locale or zone. */
function formatResetDate(iso: string): string {
  return RESET_DATE_FORMAT.format(new Date(iso)).replace(",", "");
}

export interface ResetAccountDialogProperties {
  readonly account: AccountSummary;
  readonly onResetSuccess?: (newAccountId: string) => void;
}

function isResetLocked(resetAvailableAt: string | null): boolean {
  if (!resetAvailableAt) return false;
  return new Date(resetAvailableAt).getTime() > Date.now();
}

export function ResetAccountDialog({ account, onResetSuccess }: ResetAccountDialogProperties) {
  const [open, setOpen] = useState(false);
  const resetMutation = useResetAccount(account.id);
  const toast = useToast();
  const locked = isResetLocked(account.resetAvailableAt);
  const disabled = account.status !== "active" || locked || resetMutation.isPending;

  const handleOpen = useCallback(() => setOpen(true), []);
  const handleClose = useCallback(() => setOpen(false), []);
  // mutate (not mutateAsync): the hook already toasts failures such as 429 from another tab,
  // and an awaited rejection here would be unhandled.
  const handleConfirm = useCallback(() => {
    resetMutation.mutate(undefined, {
      onSuccess: (nextAccount) => {
        toast(`Đã đặt lại tài khoản. Bắt đầu giai đoạn ${nextAccount.periodNo}.`);
        onResetSuccess?.(nextAccount.id);
      },
      onSettled: () => setOpen(false),
    });
  }, [resetMutation, onResetSuccess, toast]);

  return (
    <div className="flex items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={handleOpen}>
        Đặt lại tài khoản
      </Button>
      {locked && account.resetAvailableAt ? (
        <span className="text-xs text-muted-foreground">
          Có thể đặt lại từ {formatResetDate(account.resetAvailableAt)}
        </span>
      ) : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Xác nhận đặt lại tài khoản</DialogTitle>
            <DialogDescription>
              {`Tài khoản sẽ về ${formatNumber(account.initialCash)} đ, lệnh đang chờ bị hủy. Lịch sử giai đoạn cũ vẫn xem được.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleClose}>
              Hủy
            </Button>
            <Button type="button" disabled={resetMutation.isPending} onClick={handleConfirm}>
              Đặt lại
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

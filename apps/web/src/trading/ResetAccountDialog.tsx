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
import { useResetAccount } from "./use-trading";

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
  const locked = isResetLocked(account.resetAvailableAt);
  const disabled = account.status !== "active" || locked || resetMutation.isPending;

  const handleOpen = useCallback(() => setOpen(true), []);
  const handleClose = useCallback(() => setOpen(false), []);
  const handleConfirm = useCallback(async () => {
    const result = await resetMutation.mutateAsync();
    setOpen(false);
    onResetSuccess?.(result.id);
  }, [resetMutation, onResetSuccess]);

  return (
    <div className="flex items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={handleOpen}>
        Đặt lại tài khoản
      </Button>
      {locked && account.resetAvailableAt ? (
        <span className="text-xs text-muted-foreground">
          Có thể đặt lại từ {new Date(account.resetAvailableAt).toLocaleString("vi-VN")}
        </span>
      ) : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Xác nhận đặt lại tài khoản</DialogTitle>
            <DialogDescription>
              Giai đoạn hiện tại sẽ được đóng lại (chỉ xem) và hệ thống sẽ mở giai đoạn mới với số dư ban đầu.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleClose}>
              Hủy
            </Button>
            <Button type="button" disabled={resetMutation.isPending} onClick={handleConfirm}>
              Xác nhận
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

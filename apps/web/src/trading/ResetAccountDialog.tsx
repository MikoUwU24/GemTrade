import { MARKET_TIME_ZONE, type AccountSummary } from "@gemtrade/contracts";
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
import { formatMoney } from "../format/money";
import { formatNumber } from "../lib/format-number";
import { useResetAccount } from "./use-trading";
import { useUnlocked } from "./use-unlocked";

const RESET_DATE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function getResetDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = RESET_DATE_FORMATTERS.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    RESET_DATE_FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

/** Pinned format `dd/MM/yyyy HH:mm` in `timeZone`, whatever the browser's locale or zone. */
function formatResetDate(iso: string, timeZone: string): string {
  return getResetDateFormatter(timeZone).format(new Date(iso)).replace(",", "");
}

export interface ResetAccountDialogProperties {
  readonly account: AccountSummary;
  readonly timeZone?: string;
  readonly onResetSuccess?: (newAccountId: string) => void;
}

export function ResetAccountDialog({ account, timeZone = MARKET_TIME_ZONE.vn, onResetSuccess }: ResetAccountDialogProperties) {
  const [open, setOpen] = useState(false);
  const resetMutation = useResetAccount(account.id);
  const toast = useToast();
  const locked = !useUnlocked(account.resetAvailableAt);
  const disabled = account.status !== "active" || locked || resetMutation.isPending;
  const initialCashLabel =
    account.kind === "international"
      ? formatMoney(account.initialCash, "USD")
      : `${formatNumber(account.initialCash)} đ`;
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
          Có thể đặt lại từ {formatResetDate(account.resetAvailableAt, timeZone)}
        </span>
      ) : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Xác nhận đặt lại tài khoản</DialogTitle>
            <DialogDescription>
              {`Tài khoản sẽ về ${initialCashLabel}, lệnh đang chờ bị hủy. Lịch sử giai đoạn cũ vẫn xem được.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleClose}>Hủy</Button>
            <Button type="button" disabled={resetMutation.isPending} onClick={handleConfirm}>Đặt lại</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

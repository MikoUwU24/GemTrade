import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BUY_SELL_SEARCH_HINT, SHORTCUT_HELP } from "./shortcut-map";

export function ShortcutHelpDialog({ open, onOpenChange }: { readonly open: boolean; readonly onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Phím tắt</DialogTitle>
          <DialogDescription>{BUY_SELL_SEARCH_HINT}</DialogDescription>
        </DialogHeader>
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr><th className="py-1 pr-3">Phím</th><th className="py-1 pr-3">Ở đâu</th><th className="py-1">Tác dụng</th></tr>
          </thead>
          <tbody>
            {SHORTCUT_HELP.map((row) => (
              <tr key={row.keys} className="border-t">
                <td className="py-1 pr-3"><kbd className="rounded border px-1.5 font-mono text-xs">{row.keys}</kbd></td>
                <td className="py-1 pr-3">{row.where}</td>
                <td className="py-1">{row.action}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </DialogContent>
    </Dialog>
  );
}

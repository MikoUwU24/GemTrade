import type { SymbolOverviewResponse } from "@gemtrade/contracts";
import { formatIsoDate } from "../../../fundamentals/format";
import { corporateActionText, MISSING } from "./overview-format";

/** Dividends and splits, newest first. */
export function CorporateActionsTable({ currency, corporateActions }: Pick<SymbolOverviewResponse, "currency" | "corporateActions">) {
  return (
    <section aria-label="Cổ tức và chia tách" className="panel">
      <h2 className="border-b px-3 py-2 text-sm font-semibold">Cổ tức và chia tách</h2>
      {corporateActions.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">Chưa có cổ tức hoặc chia tách.</p>
      ) : (
        <div className="max-h-72 overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr><th className="px-3 py-1">Ngày GDKHQ</th><th className="px-3 py-1">Sự kiện</th><th className="px-3 py-1">Ngày thanh toán</th></tr>
            </thead>
            <tbody className="figures">
              {corporateActions.map((action) => (
                <tr key={`${action.kind}-${action.exDate}`} className="border-t">
                  <td className="px-3 py-1">{formatIsoDate(action.exDate)}</td>
                  <td className="px-3 py-1">{corporateActionText(action, currency)}</td>
                  <td className="px-3 py-1">{action.paymentDate === null ? MISSING : formatIsoDate(action.paymentDate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

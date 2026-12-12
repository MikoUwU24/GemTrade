import type { StatementsResponse } from "@gemtrade/contracts";
import { formatBillions, periodLabel } from "../../../fundamentals/format";

/** Rows × periods, oldest period on the left, figures in tỷ đồng. */
export function StatementsTable({ statements }: { readonly statements: StatementsResponse }) {
  const periods = statements.periods.toReversed();
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-right text-sm">
        <caption className="sr-only">Báo cáo tài chính (tỷ đồng)</caption>
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="px-2 py-1 text-left">Chỉ tiêu (tỷ đồng)</th>
            {periods.map((period) => <th key={periodLabel(period)} className="px-2 py-1">{periodLabel(period)}</th>)}
          </tr>
        </thead>
        <tbody className="figures">
          {statements.rows.map((row) => (
            <tr key={row.itemCode} className="border-t">
              <th scope="row" className="px-2 py-1 text-left font-normal">{row.label}</th>
              {row.values.toReversed().map((value, index) => (
                <td key={periodLabel(periods[index] ?? { fiscalYear: index, fiscalQuarter: 0 })} className="px-2 py-1">{formatBillions(value)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

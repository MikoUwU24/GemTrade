import type { MarketOverviewResponse } from "@gemtrade/contracts";
import { BREADTH_LABELS } from "../../market/breadth";
import { priceColorClass, priceColorVariable, type PriceColor } from "../board/price-color";

interface BreadthCount {
  readonly color: PriceColor;
  readonly count: number;
}

/** Counts of the session; limit counts only on a market with daily price limits (TSE). */
export function BreadthSummary({ breadth }: Pick<MarketOverviewResponse, "breadth">) {
  const moves: readonly BreadthCount[] = [
    { color: "up", count: breadth.up },
    { color: "ref", count: breadth.unchanged },
    { color: "down", count: breadth.down },
  ];
  const limits = [
    { color: "ceil", count: breadth.limitUp },
    { color: "floor", count: breadth.limitDown },
  ].filter((item): item is BreadthCount => item.count !== null);
  return (
    <section aria-label="Độ rộng thị trường" className="panel flex flex-wrap items-center gap-x-4 gap-y-2 p-3">
      <div className="flex h-2 min-w-40 flex-1 gap-px overflow-hidden rounded-sm" aria-hidden="true">
        {moves.map(({ color, count }) => (
          <span key={color} className="h-full basis-0" style={{ flexGrow: count, backgroundColor: priceColorVariable(color) }} />
        ))}
      </div>
      <ul className="flex flex-wrap gap-3 text-sm">
        {[...moves, ...limits].map(({ color, count }) => (
          <li key={color}>
            <span className={`font-semibold ${priceColorClass(color)}`}>{count}</span> {BREADTH_LABELS[color]}
          </li>
        ))}
      </ul>
    </section>
  );
}

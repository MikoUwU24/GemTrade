import type { InternationalMarket, MarketOverviewResponse, MarketPageRow } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { SegmentedTabs } from "../../components/SegmentedTabs";
import { displaySymbolRoot } from "../../international/exchange-label";
import { marketRowTexts, rowColor } from "../../international/market-row";
import { priceColorClass } from "../board/price-color";

type MoverKind = keyof MarketOverviewResponse["movers"];

const MOVER_OPTIONS = [
  { value: "gainers", label: "Tăng mạnh" },
  { value: "losers", label: "Giảm mạnh" },
  { value: "value", label: "Giá trị lớn" },
] as const satisfies readonly { readonly value: MoverKind; readonly label: string }[];

function MoverRow({ row, market }: { readonly row: MarketPageRow; readonly market: InternationalMarket }) {
  const texts = marketRowTexts(row, market);
  const linkParameters = useMemo(() => ({ symbol: row.symbol }), [row.symbol]);
  const colorClass = priceColorClass(rowColor(row));
  return (
    <li>
      <Link to="/symbol/$symbol" params={linkParameters} className="grid grid-cols-[minmax(0,1fr)_auto_4.5rem] items-center gap-3 px-3 py-2 text-sm hover:bg-accent">
        <span className="flex min-w-0 flex-col">
          <span className="ticker">{displaySymbolRoot(row.symbol)}</span>
          <span className="truncate text-xs text-muted-foreground">{row.name} · {texts.tradedValue}</span>
        </span>
        <span className={`text-right ${colorClass}`}>{texts.price}</span>
        <span className={`text-right font-semibold ${colorClass}`}>{texts.changePercent}</span>
      </Link>
    </li>
  );
}

interface InternationalMoversProperties {
  readonly market: InternationalMarket;
  readonly movers: MarketOverviewResponse["movers"];
}

/** BR-202: the server ranks only symbols above the market's traded-value threshold. */
export function InternationalMovers({ market, movers }: InternationalMoversProperties) {
  const [kind, setKind] = useState<MoverKind>("gainers");
  const rows = movers[kind];
  return (
    <section aria-label="Cổ phiếu nổi bật" className="panel min-w-0">
      <div className="border-b">
        <SegmentedTabs label="Xếp hạng" options={MOVER_OPTIONS} value={kind} onChange={setKind} />
      </div>
      <ol className="divide-y">
        {rows.map((row) => (
          <MoverRow key={row.symbol} row={row} market={market} />
        ))}
      </ol>
      {rows.length === 0 && <p className="p-4 text-sm text-muted-foreground">Chưa có mã nào đạt giá trị giao dịch tối thiểu.</p>}
    </section>
  );
}

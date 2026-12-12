import type { Quote } from "@gemtrade/contracts";
import { useMemo } from "react";
import { RelatedPosts } from "../RelatedPosts";
import { ForeignTab } from "./ForeignTab";
import { FundamentalsTab } from "./FundamentalsTab";
import { SymbolTabs, type SymbolTab } from "./SymbolTabs";
import { TimeSalesTab } from "./TimeSalesTab";

type DetailTab = "trades" | "foreign" | "fundamentals" | "posts";

interface SymbolDetailTabsProperties {
  readonly symbol: string;
  /** Stream symbol the processor keys the tape by (differs from `symbol` for a futures alias). */
  readonly liveSymbol: string;
  readonly priceScale: number;
  readonly quote: Quote | undefined;
}

/** Spec §4.4 tab group under the chart: Khớp lệnh, Khối ngoại, Cơ bản, Bài viết. */
export function SymbolDetailTabs({ symbol, liveSymbol, priceScale, quote }: SymbolDetailTabsProperties) {
  const tabs = useMemo<readonly SymbolTab<DetailTab>[]>(
    () => [
      { id: "trades", label: "Khớp lệnh", render: () => <TimeSalesTab symbol={liveSymbol || symbol} priceScale={priceScale} limits={quote} /> },
      { id: "foreign", label: "Khối ngoại", render: () => <ForeignTab symbol={symbol} /> },
      { id: "fundamentals", label: "Cơ bản", render: () => <FundamentalsTab symbol={symbol} /> },
      { id: "posts", label: "Bài viết", render: () => <RelatedPosts symbol={symbol} /> },
    ],
    [liveSymbol, priceScale, quote, symbol],
  );
  return <SymbolTabs key={symbol} tabs={tabs} initial="trades" />;
}

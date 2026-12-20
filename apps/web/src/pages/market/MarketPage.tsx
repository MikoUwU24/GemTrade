import type { MarketGroup } from "@gemtrade/contracts";
import { useMemo, useState } from "react";
import { SegmentedTabs } from "../../components/SegmentedTabs";
import { BreadthBar } from "../../market/BreadthBar";
import { countBreadth } from "../../market/breadth";
import { MarketSelector } from "../../market/MarketSelector";
import { IndustryHeatmap } from "../../market/IndustryHeatmap";
import { MoverList } from "../../market/MoverList";
import { liquidQuotes, topMovers, type MoverKind } from "../../market/movers";
import { useGroupQuotes } from "../../market/use-group-quotes";
import { useMarketMeta, useVolumeSpikes } from "../../market/use-market-overview";
import { VolumeSpikeList } from "../../market/VolumeSpikeList";
import { priceColor, type PriceColor } from "../board/price-color";
import { ForeignTopBlock } from "./ForeignTopBlock";

export const GROUP_OPTIONS = [
  { value: "HOSE", label: "HOSE" },
  { value: "VN30", label: "VN30" },
  { value: "HNX", label: "HNX" },
  { value: "UPCOM", label: "UPCOM" },
] as const satisfies readonly { readonly value: MarketGroup; readonly label: string }[];

type RankingKind = MoverKind | "volume_spike";

const RANKING_OPTIONS = [
  { value: "gainers", label: "Tăng mạnh" },
  { value: "losers", label: "Giảm mạnh" },
  { value: "value", label: "Giá trị lớn" },
  { value: "volume_spike", label: "KL đột biến" },
] as const satisfies readonly { readonly value: RankingKind; readonly label: string }[];

const MOVER_COUNT = 10;

function Rankings({ group, quotes, priceScaleOf }: { readonly group: MarketGroup; readonly quotes: Parameters<typeof liquidQuotes>[0]; readonly priceScaleOf: (symbol: string) => number }) {
  const [kind, setKind] = useState<RankingKind>("gainers");
  const spikes = useVolumeSpikes(group, kind === "volume_spike");
  const movers = useMemo(
    () => (kind === "volume_spike" ? [] : topMovers(liquidQuotes(quotes, priceScaleOf), kind, MOVER_COUNT)),
    [kind, quotes, priceScaleOf],
  );
  return (
    <section aria-label="Cổ phiếu nổi bật" className="panel min-w-0 self-start">
      <div className="border-b">
        <SegmentedTabs label="Xếp hạng" options={RANKING_OPTIONS} value={kind} onChange={setKind} />
      </div>
      {kind === "volume_spike" ? <VolumeSpikeList data={spikes.data} /> : <MoverList quotes={movers} priceScaleOf={priceScaleOf} />}
      {kind !== "volume_spike" && movers.length === 0 && (
        <p className="p-4 text-sm text-muted-foreground">Chưa có mã nào đạt giá trị giao dịch tối thiểu 1 tỷ đồng.</p>
      )}
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">Chỉ tính mã có giá trị giao dịch từ 1 tỷ đồng trong phiên.</p>
    </section>
  );
}

/** F-22 `/market`: full overview with the industry heatmap, rankings and volume spikes. */
export function MarketPage() {
  const [group, setGroup] = useState<MarketGroup>("HOSE");
  const [state, setState] = useState<PriceColor | null>(null);
  const { quotes, priceScaleOf, isLoading, error } = useGroupQuotes(group);
  const meta = useMarketMeta(group);
  const breadth = useMemo(() => countBreadth(quotes), [quotes]);
  const shown = useMemo(
    () => (state === null ? quotes : quotes.filter((quote) => priceColor(quote.px, quote) === state)),
    [quotes, state],
  );
  return (
    <main className="grid gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_400px]">
      <h1 className="sr-only">Toàn cảnh thị trường</h1>
      <div className="min-w-0 lg:col-span-2">
        <MarketSelector current="vn" />
      </div>
      <section aria-label="Bản đồ nhiệt" className="panel min-w-0">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b pr-3">
          <SegmentedTabs label="Nhóm cổ phiếu" options={GROUP_OPTIONS} value={group} onChange={setGroup} />
          <BreadthBar breadth={breadth} selected={state} onSelect={setState} />
        </div>
        <div className="p-1">
          <IndustryHeatmap quotes={shown} meta={meta} priceScaleOf={priceScaleOf} />
        </div>
        <p className="px-3 pb-2 text-xs text-muted-foreground">
          {isLoading ? "Đang tải dữ liệu…" : "Ô theo vốn hoá, nhóm theo ngành; mã chưa có hồ sơ doanh nghiệp nằm trong nhóm Khác. Bấm một mã để mở biểu đồ."}
        </p>
        {error && (
          <p role="status" className="px-3 pb-3 text-sm text-destructive">
            Không tải được dữ liệu thị trường, vui lòng thử lại sau.
          </p>
        )}
      </section>
      <div className="flex min-w-0 flex-col gap-3">
        <Rankings group={group} quotes={shown} priceScaleOf={priceScaleOf} />
        <ForeignTopBlock />
      </div>
    </main>
  );
}

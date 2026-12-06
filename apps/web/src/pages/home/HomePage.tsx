import { useMemo, useState } from "react";
import { SegmentedTabs } from "../../components/SegmentedTabs";
import { BreadthBar } from "../../market/BreadthBar";
import { countBreadth } from "../../market/breadth";
import { Heatmap } from "../../market/Heatmap";
import { MoverList } from "../../market/MoverList";
import { topMovers, type MoverKind } from "../../market/movers";
import { useGroupQuotes } from "../../market/use-group-quotes";
import { priceColor, type PriceColor } from "../board/price-color";

const GROUP_OPTIONS = [
  { value: "VN30", label: "VN30" },
  { value: "HOSE", label: "HOSE" },
  { value: "HNX", label: "HNX" },
  { value: "UPCOM", label: "UPCOM" },
] as const;
type HomeGroup = (typeof GROUP_OPTIONS)[number]["value"];

const MOVER_OPTIONS = [
  { value: "gainers", label: "Tăng mạnh" },
  { value: "losers", label: "Giảm mạnh" },
  { value: "value", label: "Giá trị lớn" },
] as const;
const MOVER_COUNT = 10;

export function HomePage() {
  const [group, setGroup] = useState<HomeGroup>("HOSE");
  const [moverKind, setMoverKind] = useState<MoverKind>("gainers");
  const [state, setState] = useState<PriceColor | null>(null);
  const { quotes, priceScaleOf, isLoading, error } = useGroupQuotes(group);
  const breadth = useMemo(() => countBreadth(quotes), [quotes]);
  const shown = useMemo(
    () => (state === null ? quotes : quotes.filter((quote) => priceColor(quote.px, quote) === state)),
    [quotes, state],
  );
  const movers = useMemo(() => topMovers(shown, moverKind, MOVER_COUNT), [shown, moverKind]);

  return (
    <main className="grid gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_400px]">
      <h1 className="sr-only">Toàn cảnh thị trường</h1>
      <section aria-label="Bản đồ nhiệt" className="panel min-w-0">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b pr-3">
          <SegmentedTabs label="Nhóm cổ phiếu" options={GROUP_OPTIONS} value={group} onChange={setGroup} />
          <BreadthBar breadth={breadth} selected={state} onSelect={setState} />
        </div>
        <div className="p-1">
          <Heatmap quotes={shown} priceScaleOf={priceScaleOf} />
        </div>
        <p className="px-3 pb-2 text-xs text-muted-foreground">
          {isLoading ? "Đang tải dữ liệu…" : "Ô càng lớn, giá trị giao dịch càng cao. Bấm một mã để mở biểu đồ."}
        </p>
        {error && (
          <p role="status" className="px-3 pb-3 text-sm text-destructive">
            Không tải được dữ liệu thị trường, vui lòng thử lại sau.
          </p>
        )}
      </section>
      <section aria-label="Cổ phiếu nổi bật" className="panel min-w-0 self-start">
        <div className="border-b">
          <SegmentedTabs label="Xếp hạng" options={MOVER_OPTIONS} value={moverKind} onChange={setMoverKind} />
        </div>
        <MoverList quotes={movers} priceScaleOf={priceScaleOf} />
        {!isLoading && movers.length === 0 && (
          <p className="p-4 text-sm text-muted-foreground">Không có mã nào khớp lệnh ở trạng thái này.</p>
        )}
      </section>
    </main>
  );
}

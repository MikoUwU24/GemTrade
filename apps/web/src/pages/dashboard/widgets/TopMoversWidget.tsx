import { useMemo, useState } from "react";
import { SegmentedTabs } from "../../../components/SegmentedTabs";
import { MoverList } from "../../../market/MoverList";
import { liquidQuotes, topMovers, type MoverKind } from "../../../market/movers";
import { useGroupQuotes } from "../../../market/use-group-quotes";

const MOVER_OPTIONS = [
  { value: "gainers", label: "Tăng mạnh" },
  { value: "losers", label: "Giảm mạnh" },
  { value: "value", label: "Giá trị lớn" },
] as const;

const MOVER_COUNT = 6;

export function TopMoversWidget() {
  const [kind, setKind] = useState<MoverKind>("gainers");
  const { quotes, priceScaleOf, isLoading, error } = useGroupQuotes("HOSE");
  // BR-121: the widget reads the same overview as /market, so the 1 tỷ đ threshold applies here too.
  const movers = useMemo(() => topMovers(liquidQuotes(quotes, priceScaleOf), kind, MOVER_COUNT), [quotes, priceScaleOf, kind]);

  return (
    <div className="flex flex-col gap-2 text-xs">
      <div className="-mx-3 -mt-3 border-b">
        <SegmentedTabs label="Xếp hạng cổ phiếu nổi bật" options={MOVER_OPTIONS} value={kind} onChange={setKind} />
      </div>
      {isLoading ? (
        <p className="py-4 text-center text-muted-foreground">Đang tải dữ liệu…</p>
      ) : error ? (
        <p role="alert" className="py-4 text-center text-destructive">
          Không tải được dữ liệu thị trường.
        </p>
      ) : movers.length === 0 ? (
        <p className="py-4 text-center text-muted-foreground">Chưa có dữ liệu khớp lệnh.</p>
      ) : (
        <div className="-mx-3">
          <MoverList quotes={movers} priceScaleOf={priceScaleOf} />
        </div>
      )}
    </div>
  );
}

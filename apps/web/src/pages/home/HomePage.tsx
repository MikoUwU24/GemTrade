import type { MarketGroup, Quote } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { SegmentedTabs } from "../../components/SegmentedTabs";
import { BreadthBar } from "../../market/BreadthBar";
import { countBreadth } from "../../market/breadth";
import { Heatmap } from "../../market/Heatmap";
import { MoverList } from "../../market/MoverList";
import { liquidQuotes, topMovers, type MoverKind } from "../../market/movers";
import { useGroupQuotes } from "../../market/use-group-quotes";
import { priceColor, type PriceColor } from "../board/price-color";
import { GROUP_OPTIONS } from "../market/MarketPage";
import { HomeBlogBlock } from "./HomeBlogBlock";
import { HomeNewsBlock } from "./HomeNewsBlock";
import { SignUpInvite } from "./SignUpInvite";

const MOVER_OPTIONS = [
  { value: "gainers", label: "Tăng mạnh" },
  { value: "losers", label: "Giảm mạnh" },
  { value: "value", label: "Giá trị lớn" },
] as const;

const HOME_MOVER_COUNT = 5;
const COMPACT_HEATMAP = "h-[280px] lg:h-[340px]";

interface OverviewProperties {
  readonly group: MarketGroup;
  readonly onGroupChange: (group: MarketGroup) => void;
  readonly quotes: readonly Quote[];
  readonly priceScaleOf: (symbol: string) => number;
  readonly isLoading: boolean;
  readonly hasError: boolean;
  readonly state: PriceColor | null;
  readonly onStateChange: (state: PriceColor | null) => void;
}

function HomeOverview({ group, onGroupChange, quotes, priceScaleOf, isLoading, hasError, state, onStateChange }: OverviewProperties) {
  const breadth = useMemo(() => countBreadth(quotes), [quotes]);
  const shown = useMemo(
    () => (state === null ? quotes : quotes.filter((quote) => priceColor(quote.px, quote) === state)),
    [quotes, state],
  );
  return (
    <section aria-labelledby="home-overview" className="panel min-w-0">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b pr-3">
        <h2 id="home-overview" className="px-3 font-semibold">
          Toàn cảnh
        </h2>
        <SegmentedTabs label="Nhóm cổ phiếu" options={GROUP_OPTIONS} value={group} onChange={onGroupChange} />
        <BreadthBar breadth={breadth} selected={state} onSelect={onStateChange} />
      </div>
      <div className="p-1">
        <Heatmap quotes={shown} priceScaleOf={priceScaleOf} heightClass={COMPACT_HEATMAP} />
      </div>
      <div className="flex items-center justify-between px-3 pb-2 text-xs text-muted-foreground">
        <span>{isLoading ? "Đang tải dữ liệu…" : "Ô càng lớn, giá trị giao dịch càng cao."}</span>
        <Link to="/market" className="font-semibold text-primary hover:underline">
          Xem toàn cảnh thị trường →
        </Link>
      </div>
      {hasError && (
        <p role="status" className="px-3 pb-3 text-sm text-destructive">
          Không tải được dữ liệu thị trường, vui lòng thử lại sau.
        </p>
      )}
    </section>
  );
}

function HomeMovers({ quotes, priceScaleOf, isLoading }: Pick<OverviewProperties, "quotes" | "priceScaleOf" | "isLoading">) {
  const [moverKind, setMoverKind] = useState<MoverKind>("gainers");
  const movers = useMemo(
    () => topMovers(liquidQuotes(quotes, priceScaleOf), moverKind, HOME_MOVER_COUNT),
    [quotes, priceScaleOf, moverKind],
  );
  return (
    <section aria-label="Cổ phiếu nổi bật" className="panel min-w-0">
      <div className="border-b">
        <SegmentedTabs label="Xếp hạng" options={MOVER_OPTIONS} value={moverKind} onChange={setMoverKind} />
      </div>
      <MoverList quotes={movers} priceScaleOf={priceScaleOf} />
      {!isLoading && movers.length === 0 && (
        <p className="p-4 text-sm text-muted-foreground">Chưa có mã nào đạt giá trị giao dịch tối thiểu 1 tỷ đồng.</p>
      )}
    </section>
  );
}

/**
 * F-22 `/` (§17.3): indices (header strip) → overview → latest VN news → latest blog posts (hidden
 * while there is none, BR-119) → sign-up invitation for guests. `/market` holds the full overview.
 * IndexRoute passes `isGuest`: a second useMe observer here would refetch a failed /auth/me on every
 * mount, flip IndexRoute back to its skeleton and remount this page in a loop.
 */
export function HomePage({ isGuest }: { readonly isGuest: boolean }) {
  const [group, setGroup] = useState<MarketGroup>("HOSE");
  const [state, setState] = useState<PriceColor | null>(null);
  const { quotes, priceScaleOf, isLoading, error } = useGroupQuotes(group);
  return (
    <main className="grid gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_400px]">
      <h1 className="sr-only">GemTrade — Toàn cảnh thị trường chứng khoán Việt Nam</h1>
      <div className="flex min-w-0 flex-col gap-3">
        <HomeOverview
          group={group}
          onGroupChange={setGroup}
          quotes={quotes}
          priceScaleOf={priceScaleOf}
          isLoading={isLoading}
          hasError={error !== null && error !== undefined}
          state={state}
          onStateChange={setState}
        />
        <HomeNewsBlock />
        <HomeBlogBlock />
      </div>
      <aside className="flex min-w-0 flex-col gap-3">
        <HomeMovers quotes={quotes} priceScaleOf={priceScaleOf} isLoading={isLoading} />
        {isGuest && <SignUpInvite />}
      </aside>
    </main>
  );
}

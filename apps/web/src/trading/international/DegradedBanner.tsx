import { INTERNATIONAL_MARKETS, type InternationalMarket, type MarketStatusValue } from "@gemtrade/contracts";

export interface DegradedBannerProperties {
  readonly marketStatus: MarketStatusValue | undefined;
  readonly market?: InternationalMarket;
}

export function DegradedBanner({ marketStatus, market = "us" }: DegradedBannerProperties) {
  if (marketStatus !== "degraded") {
    return null;
  }
  return (
    <div
      role="alert"
      className="rounded-lg border border-warn/40 bg-warn/10 px-4 py-2.5 text-xs font-medium text-warn"
    >
      Dữ liệu thị trường {INTERNATIONAL_MARKETS[market].displayName} đang gián đoạn — tạm ngừng đặt lệnh mới.
    </div>
  );
}

import {
  INTERNATIONAL_MARKETS,
  isInternationalMarket,
  type InternationalMarket,
  MARKET_TIME_ZONE,
  quoteUnitsOf,
  seasonCurrency,
  type Season,
  type SeasonAccountKind,
} from "@gemtrade/contracts";
import { formatMoney } from "../../format/money";
import { internationalMarketOf } from "../../international/market-display";
import { formatNumber } from "../../lib/format-number";

export type SeasonMarket = Season["market"];

export const SEASON_KIND_LABELS: Readonly<Record<SeasonAccountKind, string>> = {
  base: "Cơ sở",
  derivatives: "Phái sinh",
  international: "Quốc tế",
};

/** When the daily job of each market writes the standings, in VN time (BR-199). */
const STANDINGS_UPDATE_NOTE: Readonly<Record<SeasonMarket, string>> = {
  vn: "Cập nhật sau 16:00 mỗi ngày giao dịch.",
  us: "Cập nhật khoảng 07:30 sáng (giờ VN), sau khi sàn Mỹ đóng cửa.",
  xetra: "Cập nhật khoảng 00:30 (giờ VN), sau khi sàn châu Âu đóng cửa.",
  lse: "Cập nhật khoảng 00:30 (giờ VN), sau khi sàn châu Âu đóng cửa.",
  paris: "Cập nhật khoảng 00:30 (giờ VN), sau khi sàn châu Âu đóng cửa.",
  tse: "Cập nhật khoảng 14:30 (giờ VN), sau khi sàn Tokyo đóng cửa.",
};

const SEASON_DEFAULT_SYMBOL: Readonly<Record<InternationalMarket, string>> = {
  us: "AAPL.US",
  xetra: "SAP.DE",
  lse: "VOD.L",
  paris: "MC.PA",
  tse: "7203.T",
};

const LSE_OTHER_CURRENCY_NOTE =
  "Không giao dịch được CPG.L, IHG.L và MTLN.L vì các mã này niêm yết bằng USD hoặc EUR.";

export function seasonMarketLabel(market: SeasonMarket): string {
  return isInternationalMarket(market) ? INTERNATIONAL_MARKETS[market].displayName : "Việt Nam";
}

export function formatSeasonCash(amountMinor: number, market: SeasonMarket): string {
  return market === "vn" ? `${formatNumber(amountMinor)} đ` : formatMoney(amountMinor, seasonCurrency(market));
}

export function standingsUpdateNote(market: SeasonMarket): string {
  return STANDINGS_UPDATE_NOTE[market];
}

/** Trading scope of a non-VN season, or null for VN seasons, which keep their own rules text. */
export function seasonScopeNote(market: SeasonMarket): string | null {
  if (!isInternationalMarket(market)) return null;
  const scope = `Chỉ giao dịch mã ${seasonMarketLabel(market)} bằng ${seasonCurrency(market)}; ngày bắt đầu và kết thúc tính theo giờ ${MARKET_TIME_ZONE[market]}.`;
  return market === "lse" ? `${scope} ${LSE_OTHER_CURRENCY_NOTE}` : scope;
}

/** Mirrors the API's `SEASON_MARKET_MISMATCH` check, so the ticket locks before an order is sent. */
export function isTradableInSeason(symbol: string, market: InternationalMarket): boolean {
  return internationalMarketOf(symbol) === market && quoteUnitsOf(symbol).currency === seasonCurrency(market);
}

export function seasonDefaultSymbol(market: InternationalMarket): string {
  return SEASON_DEFAULT_SYMBOL[market];
}

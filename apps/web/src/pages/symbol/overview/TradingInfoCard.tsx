import type { SymbolOverviewResponse, TradingInfo } from "@gemtrade/contracts";
import { useMemo } from "react";
import { exchangeDisplayName } from "../../../international/exchange-label";
import { formatNumber } from "../../../lib/format-number";
import { useTradingInfo } from "../../../trading/use-trading";
import { FactList, type Fact } from "./FactList";
import { createOverviewPriceFormatter, MISSING, sessionHoursText } from "./overview-format";

type Overview = Pick<SymbolOverviewResponse, "symbol" | "market" | "exchange" | "sector" | "currency" | "priceScale" | "sessionHours">;
type PriceFormatter = ReturnType<typeof createOverviewPriceFormatter>;

/** Upper and lower price of the day: the VN band or the TSE limit; other markets have none. */
function bandText(info: TradingInfo, price: PriceFormatter): string {
  const band = info.international?.band;
  if (band) return `${price(band.floor)} – ${price(band.ceiling)}`;
  return info.limits === null ? "Không giới hạn" : `${price(info.limits.floor)} – ${price(info.limits.ceil)}`;
}

function tradingFacts(overview: Overview, info: TradingInfo | undefined, price: PriceFormatter): Fact[] {
  const { market, exchange, sector, currency, sessionHours } = overview;
  const facts: Fact[] = [
    ["Sàn", exchangeDisplayName(exchange)],
    ["Ngành", sector ?? MISSING],
    ["Tiền tệ", currency],
  ];
  if (sessionHours !== null) facts.push(["Giờ giao dịch", sessionHoursText(sessionHours, market)]);
  if (info !== undefined) facts.push(["Lô giao dịch", `${formatNumber(info.lotSize)} cp`], ["Biên độ giá trong ngày", bandText(info, price)]);
  return facts;
}

function TickTable({ ticks, price }: { readonly ticks: TradingInfo["tickSizes"]; readonly price: PriceFormatter }) {
  return (
    <details className="border-t px-3 py-2 text-sm">
      <summary className="cursor-pointer text-muted-foreground">Bước giá</summary>
      <ul className="figures mt-2 grid gap-1 sm:grid-cols-3">
        {ticks.map(({ minPrice, tick }) => (
          <li key={minPrice}>Từ {price(minPrice)}: {price(tick)}</li>
        ))}
      </ul>
    </details>
  );
}

/** Where, when and in what steps the symbol trades. An index has no trading rules, so that part is absent. */
export function TradingInfoCard({ overview }: { readonly overview: Overview }) {
  const { symbol, market, priceScale } = overview;
  const { data: info } = useTradingInfo(symbol);
  const price = useMemo(() => createOverviewPriceFormatter(market, priceScale), [market, priceScale]);
  return (
    <section aria-label="Thông tin giao dịch" className="panel">
      <h2 className="border-b px-3 py-2 text-sm font-semibold">Thông tin giao dịch</h2>
      <FactList facts={tradingFacts(overview, info, price)} />
      {info && <TickTable ticks={info.tickSizes} price={price} />}
    </section>
  );
}

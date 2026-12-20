import { INTERNATIONAL_MARKETS, type InternationalMarket } from "@gemtrade/contracts";
import { MarketSelector } from "../../market/MarketSelector";

/** F-22, F-31: overview of one international market. */
export function InternationalMarketPage({ market }: { readonly market: InternationalMarket }) {
  return (
    <main className="flex flex-col gap-3 p-3">
      <MarketSelector current={market} />
      <h1 className="text-xl font-semibold">{INTERNATIONAL_MARKETS[market].displayName}</h1>
    </main>
  );
}

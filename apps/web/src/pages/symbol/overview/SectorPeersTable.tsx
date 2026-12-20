import type { InternationalMarket, MarketPageRow } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { displaySymbolRoot } from "../../../international/exchange-label";
import { marketRowTexts, rowColor } from "../../../international/market-row";
import { priceColorClass } from "../../board/price-color";

function PeerRow({ row, market }: { readonly row: MarketPageRow; readonly market: InternationalMarket }) {
  const texts = marketRowTexts(row, market);
  const colorClass = priceColorClass(rowColor(row));
  return (
    <tr className="border-t hover:bg-accent">
      <th scope="row" className="px-3 py-1.5 text-left">
        <Link to="/symbol/$symbol" params={{ symbol: row.symbol }} className="ticker hover:underline">{displaySymbolRoot(row.symbol)}</Link>
      </th>
      <td className="max-w-48 truncate px-3 py-1.5">{row.name}</td>
      <td className={`px-3 py-1.5 text-right ${colorClass}`}>{texts.price}</td>
      <td className={`px-3 py-1.5 text-right font-semibold ${colorClass}`}>{texts.changePercent}</td>
    </tr>
  );
}

/** Same sector in the same basket, most traded first. */
export function SectorPeersTable({ market, peers }: { readonly market: InternationalMarket; readonly peers: readonly MarketPageRow[] }) {
  return (
    <section aria-label="Cùng ngành" className="panel">
      <h2 className="border-b px-3 py-2 text-sm font-semibold">Cùng ngành</h2>
      {peers.length === 0 && <p className="p-3 text-sm text-muted-foreground">Không có mã cùng ngành trong rổ.</p>}
      <table className="figures w-full text-sm">
        <tbody>{peers.map((row) => <PeerRow key={row.symbol} row={row} market={market} />)}</tbody>
      </table>
    </section>
  );
}

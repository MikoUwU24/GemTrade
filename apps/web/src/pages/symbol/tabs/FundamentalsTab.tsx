import type { PeersResponse, ShareholdersResponse, StatementsResponse } from "@gemtrade/contracts";
import { useState, type ReactNode } from "react";
import { ApiError } from "../../../api/client";
import { messageForError } from "../../../auth/error-messages";
import { SegmentedTabs } from "../../../components/SegmentedTabs";
import { useDividends, usePeers, useShareholders, useStatements } from "../../../fundamentals/fundamentals-api";
import { formatIsoDate, periodLabel } from "../../../fundamentals/format";
import { BlockFooter } from "./BlockFooter";
import { DividendsTable } from "./DividendsTable";
import { PeersTable } from "./PeersTable";
import { ShareholdersTable } from "./ShareholdersTable";
import { StatementsTable } from "./StatementsTable";
import { TrendChart, type TrendPoint } from "./TrendChart";

type Period = "year" | "quarter";
const PERIOD_OPTIONS = [
  { value: "year", label: "Năm" },
  { value: "quarter", label: "Quý" },
] as const satisfies readonly { readonly value: Period; readonly label: string }[];
const VIETCAP = "Vietcap";
const NET_PROFIT_CODE = "isa22";
// Top line per company type: banks have no "net revenue", so total operating income stands in for it.
const REVENUE_CODE: Readonly<Record<StatementsResponse["companyType"], string>> = {
  normal: "isa3",
  securities: "isa3",
  insurance: "isi64",
  bank: "isb38",
};

function trendPoints(statements: StatementsResponse): readonly TrendPoint[] {
  const values = (code: string) => statements.rows.find((row) => row.itemCode === code)?.values ?? [];
  const revenue = values(REVENUE_CODE[statements.companyType]);
  const profit = values(NET_PROFIT_CODE);
  return statements.periods
    .map((period, index) => ({ label: periodLabel(period), revenue: revenue[index] ?? null, netProfit: profit[index] ?? null }))
    .toReversed();
}

function statementsPeriod(statements: StatementsResponse): string {
  const newest = statements.periods[0];
  const oldest = statements.periods.at(-1);
  if (newest === undefined || oldest === undefined) return "—";
  const published = newest.publicDate === null ? "" : ` (công bố ${formatIsoDate(newest.publicDate)})`;
  return `${periodLabel(oldest)}–${periodLabel(newest)}${published}`;
}

function peersPeriod(peers: PeersResponse): string {
  return peers.asOf === null ? peers.period : `${peers.period}, dữ liệu ngày ${formatIsoDate(peers.asOf)}`;
}

function shareholdersPeriod(items: ShareholdersResponse["items"]): string {
  const latest = items.map((item) => item.publicDate).toSorted().at(-1);
  return latest === undefined ? "—" : `công bố ${formatIsoDate(latest)}`;
}

function Block({ title, children, footer }: { readonly title: string; readonly children: ReactNode; readonly footer: ReactNode }) {
  return (
    <section aria-label={title} className="rounded border">
      <h3 className="border-b px-3 py-1.5 text-sm font-semibold">{title}</h3>
      {children}
      {footer}
    </section>
  );
}

function QueryState({ error }: { readonly error: Error | null }) {
  if (error === null) return <p className="p-3 text-sm text-muted-foreground">Đang tải…</p>;
  return <p role="alert" className="p-3 text-sm text-destructive">{messageForError(error)}</p>;
}

function StatementsBlock({ symbol }: { readonly symbol: string }) {
  const [period, setPeriod] = useState<Period>("year");
  const statements = useStatements(symbol, period);
  const data = statements.data;
  return (
    <Block title="Báo cáo tài chính" footer={<BlockFooter period={data ? statementsPeriod(data) : "—"} source={VIETCAP} />}>
      <SegmentedTabs label="Kỳ báo cáo" options={PERIOD_OPTIONS} value={period} onChange={setPeriod} />
      {data ? (
        <>
          <TrendChart points={trendPoints(data)} />
          <StatementsTable statements={data} />
        </>
      ) : (
        <QueryState error={statements.error} />
      )}
    </Block>
  );
}

function PeersBlock({ symbol }: { readonly symbol: string }) {
  const peers = usePeers(symbol);
  return (
    <Block title={`So sánh cùng ngành${peers.data?.industry ? ` (${peers.data.industry})` : ""}`} footer={<BlockFooter period={peers.data ? peersPeriod(peers.data) : "—"} source={VIETCAP} />}>
      {peers.data ? <PeersTable peers={peers.data} /> : <QueryState error={peers.error} />}
    </Block>
  );
}

function OwnershipBlocks({ symbol }: { readonly symbol: string }) {
  const shareholders = useShareholders(symbol);
  const dividends = useDividends(symbol);
  const dividendSources = [...new Set((dividends.data?.items ?? []).map((item) => item.source))].join(", ") || "—";
  return (
    <>
      <Block title="Cổ đông lớn" footer={<BlockFooter period={shareholders.data ? shareholdersPeriod(shareholders.data.items) : "—"} source={VIETCAP} />}>
        {shareholders.data ? <ShareholdersTable items={shareholders.data.items} /> : <QueryState error={shareholders.error} />}
      </Block>
      <Block title="Lịch sử cổ tức" footer={<BlockFooter period="theo ngày giao dịch không hưởng quyền" source={dividendSources} />}>
        {dividends.data ? <DividendsTable items={dividends.data.items} /> : <QueryState error={dividends.error} />}
      </Block>
    </>
  );
}

/** F-25 "Cơ bản" tab: statements with trend chart, industry peers, major shareholders and dividends (BR-131). */
export function FundamentalsTab({ symbol }: { readonly symbol: string }) {
  const statements = useStatements(symbol, "year");
  if (statements.error instanceof ApiError && statements.error.code === "FUNDAMENTALS_NOT_FOUND") {
    return <p className="p-3 text-sm text-muted-foreground">{messageForError(statements.error)}</p>;
  }
  return (
    <div className="grid gap-3 p-3 xl:grid-cols-2">
      <div className="xl:col-span-2"><StatementsBlock symbol={symbol} /></div>
      <PeersBlock symbol={symbol} />
      <div className="flex flex-col gap-3"><OwnershipBlocks symbol={symbol} /></div>
    </div>
  );
}

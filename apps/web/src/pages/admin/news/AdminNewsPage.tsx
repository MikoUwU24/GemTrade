import type { NewsItem, NewsSource } from "@gemtrade/contracts";
import { useCallback } from "react";
import { messageForError } from "../../../auth/error-messages";
import { useMe } from "../../../auth/use-me";
import { useLatestNews } from "../../../news/news-api";
import { NewsAliasPanel } from "./NewsAliasPanel";
import { useNewsSources, useRemoveNewsTag, useToggleNewsSource } from "./use-admin-news";

const RECENT_COUNT = 20;
const REGION_LABELS: Readonly<Record<NewsSource["region"], string>> = { vn: "Việt Nam", us: "Mỹ", eu: "Châu Âu", jp: "Nhật Bản" };

function SourceRow({ source, onToggle, busy }: { readonly source: NewsSource; readonly onToggle: (source: NewsSource) => void; readonly busy: boolean }) {
  const handleChange = useCallback(() => onToggle(source), [onToggle, source]);
  return (
    <tr className="border-t">
      <td className="px-2 py-1.5 font-medium">{source.name}</td>
      <td className="px-2 py-1.5">{REGION_LABELS[source.region]}</td>
      <td className="px-2 py-1.5 tabular-nums">{source.consecutiveFailures}</td>
      <td className="max-w-64 truncate px-2 py-1.5 text-muted-foreground" title={source.lastError ?? ""}>
        {source.lastError ?? "—"}
      </td>
      <td className="px-2 py-1.5">
        <input type="checkbox" role="switch" aria-label={`Bật nguồn ${source.name}`} checked={source.enabled} disabled={busy} onChange={handleChange} />
      </td>
    </tr>
  );
}

function TagButton({ item, symbol, onRemove }: { readonly item: NewsItem; readonly symbol: string; readonly onRemove: (newsId: string, symbol: string) => void }) {
  const handleClick = useCallback(() => onRemove(item.id, symbol), [onRemove, item.id, symbol]);
  return (
    <button type="button" onClick={handleClick} aria-label={`Gỡ mã ${symbol} khỏi tin ${item.title}`} className="rounded bg-accent px-1.5 py-0.5 text-xs font-semibold hover:bg-destructive/20">
      {symbol} ×
    </button>
  );
}

function AdminNewsContent() {
  const sources = useNewsSources();
  const toggle = useToggleNewsSource();
  const remove = useRemoveNewsTag();
  const recent = useLatestNews({ region: "vn" }, RECENT_COUNT);
  const handleToggle = useCallback((source: NewsSource) => toggle.mutate({ id: source.id, enabled: !source.enabled }), [toggle]);
  const handleRemove = useCallback((newsId: string, symbol: string) => remove.mutate({ newsId, symbol }), [remove]);
  const error = sources.error ?? toggle.error ?? remove.error;
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <h1 className="text-2xl font-semibold">Nguồn tin</h1>
      {error && <p role="alert" className="text-sm text-destructive">{messageForError(error)}</p>}
      <table className="panel w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-2 py-1.5">Nguồn</th>
            <th className="px-2 py-1.5">Khu vực</th>
            <th className="px-2 py-1.5">Lỗi liên tiếp</th>
            <th className="px-2 py-1.5">Lỗi gần nhất</th>
            <th className="px-2 py-1.5">Bật</th>
          </tr>
        </thead>
        <tbody>
          {(sources.data ?? []).map((source) => (
            <SourceRow key={source.id} source={source} onToggle={handleToggle} busy={toggle.isPending} />
          ))}
        </tbody>
      </table>
      <NewsAliasPanel />
      <h2 className="text-lg font-medium">Gỡ mã gắn sai (tin Việt Nam gần nhất)</h2>
      <ul className="panel divide-y">
        {(recent.data?.items ?? []).map((item) => (
          <li key={item.id} className="flex flex-col gap-1 px-3 py-2 text-sm">
            <span>{item.title}</span>
            <span className="flex flex-wrap gap-1.5">
              {item.symbols.map((symbol) => (
                <TagButton key={symbol} item={item} symbol={symbol} onRemove={handleRemove} />
              ))}
            </span>
          </li>
        ))}
      </ul>
    </main>
  );
}

/** F-29 admin (BR-150 toggles, BR-153 tag removal, BR-161 aliases). */
export function AdminNewsPage() {
  const { me } = useMe();
  if (me?.role !== "admin") {
    return (
      <main className="mx-auto max-w-5xl p-4">
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          Không có quyền
        </p>
      </main>
    );
  }
  return <AdminNewsContent />;
}

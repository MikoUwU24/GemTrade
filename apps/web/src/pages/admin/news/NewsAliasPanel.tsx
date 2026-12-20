import type { NewsAlias } from "@gemtrade/contracts";
import { useCallback, useState, type ChangeEvent, type SyntheticEvent } from "react";
import { messageForError } from "../../../auth/error-messages";
import { useNewsAliases, useToggleNewsAlias } from "./use-admin-news";

function AliasRow({ alias, onToggle, busy }: { readonly alias: NewsAlias; readonly onToggle: (alias: NewsAlias) => void; readonly busy: boolean }) {
  const handleChange = useCallback(() => onToggle(alias), [onToggle, alias]);
  return (
    <li className="flex items-center justify-between px-3 py-2 text-sm">
      <span>{alias.alias}</span>
      <input type="checkbox" role="switch" aria-label={`Dùng tên ${alias.alias} cho ${alias.symbol}`} checked={alias.enabled} disabled={busy} onChange={handleChange} />
    </li>
  );
}

/** BR-161: names that tag international news with a symbol; a common word is turned off here. */
export function NewsAliasPanel() {
  const [draft, setDraft] = useState("");
  const [symbol, setSymbol] = useState("");
  const aliases = useNewsAliases(symbol);
  const toggle = useToggleNewsAlias();
  const { mutate } = toggle;
  const handleDraft = useCallback((event: ChangeEvent<HTMLInputElement>) => setDraft(event.target.value), []);
  const handleSubmit = useCallback(
    (event: SyntheticEvent) => {
      event.preventDefault();
      setSymbol(draft.trim().toUpperCase());
    },
    [draft],
  );
  const handleToggle = useCallback((alias: NewsAlias) => mutate({ ...alias, enabled: !alias.enabled }), [mutate]);
  const error = aliases.error ?? toggle.error;
  return (
    <section className="flex flex-col gap-2" aria-label="Tên gọi">
      <h2 className="text-lg font-medium">Tên gọi dùng để gắn mã tin quốc tế</h2>
      <form onSubmit={handleSubmit} className="flex gap-2">
        <input value={draft} onChange={handleDraft} aria-label="Mã quốc tế" placeholder="VD: SHEL.L" className="rounded-md border bg-background px-2 py-1 text-sm" />
        <button type="submit" className="rounded-md border px-3 py-1 text-sm hover:bg-accent">Xem tên gọi</button>
      </form>
      {error && <p role="alert" className="text-sm text-destructive">{messageForError(error)}</p>}
      {aliases.data?.length === 0 && <p className="text-sm text-muted-foreground">Mã {symbol} chưa có tên gọi.</p>}
      <ul className="panel divide-y">
        {(aliases.data ?? []).map((alias) => (
          <AliasRow key={alias.alias} alias={alias} onToggle={handleToggle} busy={toggle.isPending} />
        ))}
      </ul>
    </section>
  );
}

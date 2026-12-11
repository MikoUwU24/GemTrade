import { useCallback } from "react";

import { Button } from "@/components/ui/button";

import type { CsvExportKind } from "./journal-api";
import { formatInteger } from "./journal-format";

interface ExportButtonsProperties {
  readonly exportsLeft: number;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onExport: (kind: CsvExportKind) => void;
}

const EXPORTS: readonly { readonly kind: CsvExportKind; readonly label: string }[] = [
  { kind: "orders", label: "Xuất lệnh" },
  { kind: "fills", label: "Xuất khớp lệnh" },
  { kind: "ledger", label: "Xuất sổ cái" },
];

interface ExportButtonProperties {
  readonly kind: CsvExportKind;
  readonly label: string;
  readonly disabled: boolean;
  readonly onExport: (kind: CsvExportKind) => void;
}

function ExportButton({ kind, label, disabled, onExport }: ExportButtonProperties) {
  const handleClick = useCallback(() => onExport(kind), [kind, onExport]);
  return <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={handleClick}>{label}</Button>;
}

export function ExportButtons({ exportsLeft, busy, error, onExport }: ExportButtonsProperties) {
  return (
    <section aria-label="Xuất CSV" className="flex flex-wrap items-center gap-2">
      {EXPORTS.map((item) => (
        <ExportButton key={item.kind} kind={item.kind} label={item.label} disabled={busy || exportsLeft === 0} onExport={onExport} />
      ))}
      <span className="text-xs text-muted-foreground">{`Còn ${formatInteger(exportsLeft)} lượt hôm nay`}</span>
      {error && <p role="alert" className="w-full text-xs text-down">{error}</p>}
    </section>
  );
}

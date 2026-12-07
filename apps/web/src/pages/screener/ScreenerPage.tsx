import type { ScreenCondition, ScreenerFieldId, ScreenerFieldInfo, ScreenQuery, ScreenSort } from "@gemtrade/contracts";
import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { messageForError } from "../../auth/error-messages";
import { useMe } from "../../auth/use-me";
import { ConditionBuilder } from "./ConditionBuilder";
import { PresetChips } from "./PresetChips";
import { SavedScreensPanel } from "./SavedScreensPanel";
import { ScreenerTable } from "./ScreenerTable";
import { useScreenerApi, useScreenerFields, useScreenerPresets, useScreenerRun } from "./use-screener";

export interface ScreenerPageProperties {
  readonly query: ScreenQuery;
  readonly onQueryChange: (next: ScreenQuery) => void;
}

const EMPTY_FIELDS: readonly ScreenerFieldInfo[] = [];

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function useCsvExport(query: ScreenQuery) {
  const api = useScreenerApi();
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const handleExport = useCallback(() => {
    setIsExporting(true);
    setExportError(null);
    void api
      .exportCsv(query)
      .then(({ blob, filename }) => triggerBlobDownload(blob, filename ?? "screener.csv"))
      .catch((error: unknown) => setExportError(messageForError(error)))
      .finally(() => setIsExporting(false));
  }, [api, query]);

  return { isExporting, exportError, handleExport };
}

function useScreenerHandlers(query: ScreenQuery, onQueryChange: (next: ScreenQuery) => void) {
  const handleConditionsChange = useCallback(
    (conditions: ScreenCondition[]) => onQueryChange({ ...query, conditions, offset: 0 }),
    [onQueryChange, query],
  );
  const handleSelectPreset = useCallback(
    (presetQuery: ScreenQuery) => onQueryChange({ ...presetQuery, offset: 0 }),
    [onQueryChange],
  );
  const handleReset = useCallback(
    () => onQueryChange({ ...query, conditions: [], offset: 0 }),
    [onQueryChange, query],
  );
  const handleSortChange = useCallback(
    (sort: ScreenSort) => onQueryChange({ ...query, sort, offset: 0 }),
    [onQueryChange, query],
  );
  const handleOffsetChange = useCallback(
    (offset: number) => onQueryChange({ ...query, offset }),
    [onQueryChange, query],
  );
  return { handleConditionsChange, handleSelectPreset, handleReset, handleSortChange, handleOffsetChange };
}

export function ScreenerPage({ query, onQueryChange }: ScreenerPageProperties) {
  const { me } = useMe();
  const isVerified = me !== null && me.emailVerified;
  const fieldsQuery = useScreenerFields();
  const presetsQuery = useScreenerPresets();
  const runQuery = useScreenerRun(query);
  const { isExporting, exportError, handleExport } = useCsvExport(query);
  const handlers = useScreenerHandlers(query, onQueryChange);

  const fields = fieldsQuery.data ?? EMPTY_FIELDS;
  const fieldsById = useMemo<ReadonlyMap<ScreenerFieldId, ScreenerFieldInfo>>(
    () => new Map(fields.map((field) => [field.id, field])),
    [fields],
  );

  return (
    <main className="mx-auto max-w-7xl space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Bộ lọc cổ phiếu</h1>
          {runQuery.data && <p className="text-xs text-muted-foreground">Dữ liệu phiên {runQuery.data.asOf}</p>}
        </div>
        {isVerified && (
          <Button type="button" variant="outline" size="sm" disabled={isExporting} onClick={handleExport}>
            Xuất CSV
          </Button>
        )}
      </div>
      {exportError !== null && <p role="alert" className="text-sm text-destructive">{exportError}</p>}
      <PresetChips presets={presetsQuery.data ?? []} hasConditions={query.conditions.length > 0} onSelectPreset={handlers.handleSelectPreset} onReset={handlers.handleReset} />
      <ConditionBuilder conditions={query.conditions} fields={fields} onChange={handlers.handleConditionsChange} />
      {isVerified && <SavedScreensPanel currentQuery={query} onLoadQuery={handlers.handleSelectPreset} />}
      {runQuery.isError && <p role="alert" className="text-sm text-destructive">{messageForError(runQuery.error)}</p>}
      {runQuery.isLoading && <p className="text-sm text-muted-foreground">Đang tải kết quả lọc...</p>}
      {runQuery.data && (
        <ScreenerTable result={runQuery.data} query={query} fieldsById={fieldsById} isFetching={runQuery.isFetching} onSortChange={handlers.handleSortChange} onOffsetChange={handlers.handleOffsetChange} />
      )}
    </main>
  );
}

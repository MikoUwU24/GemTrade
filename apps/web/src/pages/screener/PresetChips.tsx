import type { ScreenerPreset, ScreenQuery } from "@gemtrade/contracts";
import { useCallback } from "react";
import { Button } from "@/components/ui/button";

interface PresetChipButtonProperties {
  readonly preset: ScreenerPreset;
  readonly onSelect: (query: ScreenQuery) => void;
}

function PresetChipButton({ preset, onSelect }: PresetChipButtonProperties) {
  const handleClick = useCallback(() => onSelect(preset.query), [onSelect, preset.query]);
  return (
    <Button type="button" variant="outline" size="sm" onClick={handleClick}>
      {preset.name}
    </Button>
  );
}

interface PresetChipsProperties {
  readonly presets: readonly ScreenerPreset[];
  readonly hasConditions: boolean;
  readonly onSelectPreset: (query: ScreenQuery) => void;
  readonly onReset: () => void;
}

export function PresetChips({ presets, hasConditions, onSelectPreset, onReset }: PresetChipsProperties) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-medium text-muted-foreground">Bộ lọc mẫu:</span>
      {presets.map((preset) => (
        <PresetChipButton key={preset.id} preset={preset} onSelect={onSelectPreset} />
      ))}
      {hasConditions && (
        <Button type="button" variant="ghost" size="sm" onClick={onReset}>
          Xóa bộ lọc
        </Button>
      )}
    </div>
  );
}

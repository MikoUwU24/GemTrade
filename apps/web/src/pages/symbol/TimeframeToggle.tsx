import { timeframeSchema, type Timeframe } from "@gemtrade/contracts";
import { useCallback } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

interface TimeframeToggleProperties {
  readonly value: Timeframe;
  readonly onChange: (next: Timeframe) => void;
}

export function TimeframeToggle({ value, onChange }: TimeframeToggleProperties) {
  // Radix reports "" when the active item is clicked again; a timeframe must always be selected.
  const handleValueChange = useCallback(
    (next: string) => {
      const parsed = timeframeSchema.safeParse(next);
      if (parsed.success) onChange(parsed.data);
    },
    [onChange],
  );

  return (
    <ToggleGroup type="single" variant="outline" value={value} onValueChange={handleValueChange} aria-label="Khung thời gian">
      {timeframeSchema.options.map((timeframe) => (
        <ToggleGroupItem key={timeframe} value={timeframe}>
          {timeframe}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

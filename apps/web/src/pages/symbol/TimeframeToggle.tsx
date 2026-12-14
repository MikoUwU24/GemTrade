import { timeframeSchema, type PriceClass, type Timeframe } from "@gemtrade/contracts";
import { useCallback } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const DELAYED_TIMEFRAMES: readonly Timeframe[] = ["15m", "1h", "1D", "1W", "1M"];

interface TimeframeToggleProperties {
  readonly value: Timeframe;
  readonly onChange: (next: Timeframe) => void;
  readonly priceClass?: PriceClass | undefined;
}

export function TimeframeToggle({ value, onChange, priceClass }: TimeframeToggleProperties) {
  // Radix reports "" when the active item is clicked again; a timeframe must always be selected.
  const handleValueChange = useCallback(
    (next: string) => {
      const parsed = timeframeSchema.safeParse(next);
      if (parsed.success) onChange(parsed.data);
    },
    [onChange],
  );
  const options = priceClass === "delayed" ? DELAYED_TIMEFRAMES : timeframeSchema.options;

  return (
    <ToggleGroup type="single" variant="outline" value={value} onValueChange={handleValueChange} aria-label="Khung thời gian">
      {options.map((timeframe) => (
        <ToggleGroupItem key={timeframe} value={timeframe}>
          {timeframe}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

import { chartLayoutSchema, type ChartType } from "@gemtrade/contracts";
import { useCallback } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const LABELS: Record<ChartType, string> = { candle: "Nến", line: "Đường", area: "Vùng", heikin_ashi: "Heikin-Ashi" };

export function ChartTypeToggle({ chartType, onChange }: { readonly chartType: ChartType; readonly onChange: (next: ChartType) => void }) {
  const handleChange = useCallback((value: string) => {
    const parsed = chartLayoutSchema.shape.chartType.safeParse(value);
    if (parsed.success) onChange(parsed.data);
  }, [onChange]);
  return (
    <ToggleGroup type="single" variant="outline" aria-label="Loại biểu đồ" value={chartType} onValueChange={handleChange}>
      {chartLayoutSchema.shape.chartType.options.map((value) => <ToggleGroupItem key={value} value={value}>{LABELS[value]}</ToggleGroupItem>)}
    </ToggleGroup>
  );
}

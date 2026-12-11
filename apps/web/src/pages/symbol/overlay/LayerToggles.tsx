import type { ChartLayout } from "@gemtrade/contracts";

const LABELS = {
  cost: "Giá vốn", orders: "Lệnh", fills: "Khớp lệnh", events: "Sự kiện", liquidation: "Thanh lý",
} as const;

interface LayerTogglesProperties {
  readonly layers: ChartLayout["layers"];
  readonly onChange: (layers: ChartLayout["layers"]) => void;
}

export function LayerToggles({ layers, onChange }: LayerTogglesProperties) {
  return (
    <div aria-label="Lớp biểu đồ" className="flex flex-wrap gap-x-4 gap-y-2 px-1 text-xs">
      {(Object.keys(LABELS) as (keyof ChartLayout["layers"])[]).map((key) => (
        <label key={key} className="inline-flex items-center gap-1.5">
          {/* eslint-disable-next-line react/jsx-no-bind -- Each checkbox must close over its own layer key. */}
          <input type="checkbox" checked={layers[key]} onChange={() => onChange({ ...layers, [key]: !layers[key] })} />
          {LABELS[key]}
        </label>
      ))}
    </div>
  );
}

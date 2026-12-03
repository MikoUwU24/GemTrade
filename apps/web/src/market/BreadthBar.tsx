import { useCallback, useMemo } from "react";
import { priceColorClass, priceColorVariable, type PriceColor } from "../pages/board/price-color";
import { BREADTH_LABELS, BREADTH_ORDER, type Breadth } from "./breadth";

interface BreadthBarProperties {
  readonly breadth: Breadth;
  readonly selected: PriceColor | null;
  readonly onSelect: (next: PriceColor | null) => void;
}

interface SegmentProperties {
  readonly color: PriceColor;
  readonly count: number;
  readonly isSelected: boolean;
  readonly isDimmed: boolean;
  readonly onSelect: (next: PriceColor | null) => void;
}

function Segment({ color, count, isSelected, isDimmed, onSelect }: SegmentProperties) {
  const handleClick = useCallback(() => onSelect(isSelected ? null : color), [color, isSelected, onSelect]);
  const style = useMemo(() => ({ flexGrow: count, backgroundColor: priceColorVariable(color) }), [count, color]);
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden
      title={`${BREADTH_LABELS[color]}: ${count} mã`}
      onClick={handleClick}
      className={`h-full basis-0 cursor-pointer transition-[flex-grow,opacity] duration-300 ${isDimmed ? "opacity-30" : ""}`}
      style={style}
    />
  );
}

function CountButton({ color, count, isSelected, isDimmed, onSelect }: SegmentProperties) {
  const handleClick = useCallback(() => onSelect(isSelected ? null : color), [color, isSelected, onSelect]);
  return (
    <button
      type="button"
      aria-pressed={isSelected}
      onClick={handleClick}
      className={`rounded-sm px-1.5 py-0.5 text-xs whitespace-nowrap hover:bg-accent ${isSelected ? "bg-accent" : ""} ${isDimmed ? "opacity-60" : ""}`}
    >
      <span className={`font-semibold ${priceColorClass(color)}`}>{count}</span>{" "}
      <span className="text-muted-foreground">{BREADTH_LABELS[color]}</span>
    </button>
  );
}

/** Market breadth that doubles as a filter: press a state to keep only its instruments, again to clear. */
export function BreadthBar({ breadth, selected, onSelect }: BreadthBarProperties) {
  const segments = BREADTH_ORDER.map((color) => ({
    color,
    count: breadth[color],
    isSelected: selected === color,
    isDimmed: selected !== null && selected !== color,
    onSelect,
  }));
  return (
    <div role="group" aria-label="Lọc theo trạng thái giá" className="flex min-w-0 grow basis-full flex-wrap items-center gap-x-3 gap-y-1.5 px-3 pb-2 md:basis-0 md:px-0 md:pb-0">
      <div className="flex h-2 min-w-40 flex-1 gap-px overflow-hidden rounded-sm">
        {segments.filter((item) => item.count > 0).map((item) => (
          <Segment key={item.color} {...item} />
        ))}
      </div>
      <div className="flex flex-wrap gap-0.5">
        {segments.map((item) => (
          <CountButton key={item.color} {...item} />
        ))}
      </div>
    </div>
  );
}

import { useCallback } from "react";

interface SegmentedOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
}

interface SegmentProperties<Value extends string> {
  readonly option: SegmentedOption<Value>;
  readonly isActive: boolean;
  readonly onSelect: (value: Value) => void;
}

function Segment<Value extends string>({ option, isActive, onSelect }: SegmentProperties<Value>) {
  const handleClick = useCallback(() => onSelect(option.value), [onSelect, option.value]);
  return (
    <button
      type="button"
      role="tab"
      aria-selected={isActive}
      onClick={handleClick}
      className={`shrink-0 border-b-2 px-3 py-2 text-sm whitespace-nowrap transition-colors ${
        isActive
          ? "border-primary font-semibold text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground"
      }`}
    >
      {option.label}
    </button>
  );
}

interface SegmentedTabsProperties<Value extends string> {
  readonly label: string;
  readonly options: readonly SegmentedOption<Value>[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
}

export function SegmentedTabs<Value extends string>({ label, options, value, onChange }: SegmentedTabsProperties<Value>) {
  return (
    <div role="tablist" aria-label={label} className="flex overflow-x-auto [scrollbar-width:none]">
      {options.map((option) => (
        <Segment key={option.value} option={option} isActive={option.value === value} onSelect={onChange} />
      ))}
    </div>
  );
}

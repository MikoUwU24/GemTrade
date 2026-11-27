import { useEffect, useRef, useState } from "react";

export interface QuoteCellProperties {
  readonly value: number;
  readonly formatted: string;
  readonly colorClass: string;
  readonly scheduleFrame?: (callback: FrameRequestCallback) => number;
}

const defaultScheduleFrame = (callback: FrameRequestCallback): number =>
  globalThis.requestAnimationFrame(callback);

export function QuoteCell({
  value,
  formatted,
  colorClass,
  scheduleFrame = defaultScheduleFrame,
}: QuoteCellProperties) {
  const previousReference = useRef<number | null>(null);
  const [flashClass, setFlashClass] = useState("");

  useEffect(() => {
    const previous = previousReference.current;
    previousReference.current = value;
    if (previous === null || previous === 0 || value === 0 || previous === value) return;
    setFlashClass(value > previous ? "flash-up" : "flash-down");
    scheduleFrame(() => {
      setFlashClass("");
    });
  }, [value, scheduleFrame]);

  return <span className={`tabular-nums ${colorClass} ${flashClass}`.trim()}>{formatted}</span>;
}

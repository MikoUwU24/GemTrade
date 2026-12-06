import { useMemo } from "react";
import { sparklineShape } from "./sparkline-path";

interface SparklineProperties {
  readonly values: readonly number[];
  readonly baseline: number;
  readonly color: string;
  readonly width: number;
  readonly height: number;
}

const PADDING = 1;

export function Sparkline({ values, baseline, color, width, height }: SparklineProperties) {
  const { line, baselineY } = useMemo(
    () => sparklineShape(values, baseline, { width, height }),
    [values, baseline, width, height],
  );
  return (
    <svg
      aria-hidden
      viewBox={`0 ${-PADDING} ${width} ${height + PADDING + PADDING}`}
      preserveAspectRatio="none"
      className="block size-full"
    >
      <line x1={0} x2={width} y1={baselineY} y2={baselineY} stroke="var(--ref)" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" opacity={0.7} />
      <path d={line} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export interface SparklineBox {
  readonly width: number;
  readonly height: number;
}

interface SparklineShape {
  readonly line: string;
  readonly baselineY: number;
}

/** SVG path of `values` scaled to the box, with the reference price kept inside the vertical range. */
export function sparklineShape(values: readonly number[], baseline: number, box: SparklineBox): SparklineShape {
  const low = Math.min(baseline, ...values);
  const span = Math.max(baseline, ...values) - low || 1;
  const toY = (value: number) => box.height - ((value - low) / span) * box.height;
  const stepX = box.width / Math.max(1, values.length - 1);
  const points = values.map((value, index) => `${(index * stepX).toFixed(1)},${toY(value).toFixed(1)}`);
  return { line: points.length > 0 ? `M${points.join("L")}` : "", baselineY: toY(baseline) };
}

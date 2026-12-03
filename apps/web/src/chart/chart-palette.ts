export interface ChartPalette {
  readonly background: string;
  readonly text: string;
  readonly grid: string;
  readonly up: string;
  readonly down: string;
}

/** Canvas cannot resolve CSS variables, so the active theme's values are read once per theme change. */
export function readChartPalette(element: Element): ChartPalette {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(`--${name}`).trim();
  return {
    background: token("panel"),
    text: token("muted-foreground"),
    grid: token("border"),
    up: token("up"),
    down: token("down"),
  };
}

import { useEffect, useState, type RefObject } from "react";
import type { ChartSurface } from "./surface";
import { useChartSurfaceFactory } from "./surface-context";

/** Chart surface bound to a container for as long as the component is mounted. */
export function useChartSurface(chartContainer: RefObject<HTMLElement | null>): ChartSurface | null {
  const createSurface = useChartSurfaceFactory();
  const [surface, setSurface] = useState<ChartSurface | null>(null);

  useEffect(() => {
    const container = chartContainer.current;
    if (!container) return undefined;
    const created = createSurface(container);
    setSurface(created);
    return () => {
      created.dispose();
      setSurface(null);
    };
  }, [chartContainer, createSurface]);

  return surface;
}

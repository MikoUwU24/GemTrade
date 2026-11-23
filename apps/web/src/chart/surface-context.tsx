import { createContext, useContext, type ReactNode } from "react";
import type { ChartSurfaceFactory } from "./surface";

const ChartSurfaceContext = createContext<ChartSurfaceFactory | null>(null);

interface ChartSurfaceProviderProperties {
  readonly factory: ChartSurfaceFactory;
  readonly children: ReactNode;
}

export function ChartSurfaceProvider({ factory, children }: ChartSurfaceProviderProperties) {
  return <ChartSurfaceContext.Provider value={factory}>{children}</ChartSurfaceContext.Provider>;
}

export function useChartSurfaceFactory(): ChartSurfaceFactory {
  const factory = useContext(ChartSurfaceContext);
  if (!factory) {
    throw new Error("useChartSurfaceFactory must be used inside <ChartSurfaceProvider>; wrap the app root.");
  }
  return factory;
}

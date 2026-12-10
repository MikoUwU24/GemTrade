import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApiProvider } from "./api/context";
import { createApiClient } from "./api/client";
import { shouldRetryRequest } from "./api/retry-policy";
import { registerServiceWorker } from "./pwa/register-sw";
import { createLightweightSurface } from "./chart/lightweight-surface";
import { ChartSurfaceProvider } from "./chart/surface-context";
import { RealtimeProvider } from "./realtime/RealtimeProvider";
import { router } from "./router";
import { ThemeProvider } from "./theme/ThemeProvider";
import "@fontsource-variable/archivo/wdth.css";
import "./styles.css";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: shouldRetryRequest } } });
const apiClient = createApiClient((input, init) => fetch(input, init));
const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element in index.html.");

registerServiceWorker({ enabled: import.meta.env.PROD, navigator })?.catch((error: unknown) => {
  // The app works without it; only the offline page and install prompt are lost.
  console.warn("service worker registration failed", error);
});

createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider>
    <ApiProvider client={apiClient}>
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider>
          <ChartSurfaceProvider factory={createLightweightSurface}>
            <RouterProvider router={router} />
          </ChartSurfaceProvider>
        </RealtimeProvider>
      </QueryClientProvider>
    </ApiProvider>
    </ThemeProvider>
  </StrictMode>,
);

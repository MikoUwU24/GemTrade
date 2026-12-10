export const SERVICE_WORKER_URL = "/sw.js";

type ServiceWorkerHost = {
  readonly serviceWorker?: Pick<ServiceWorkerContainer, "register">;
};

// Keyed by the navigator so tests with fresh fakes stay independent; the app has exactly one.
const registrations = new WeakMap<object, Promise<ServiceWorkerRegistration>>();

/**
 * Registers the app's service worker (offline fallback + push, F-28) once per navigator.
 * Disabled on the Vite dev server, where a caching worker would serve stale modules.
 */
export function registerServiceWorker(options: {
  readonly enabled: boolean;
  readonly navigator: ServiceWorkerHost;
}): Promise<ServiceWorkerRegistration> | undefined {
  const container = options.navigator.serviceWorker;
  if (!options.enabled || container === undefined) return undefined;
  const existing = registrations.get(container);
  if (existing !== undefined) return existing;
  const registration = container.register(SERVICE_WORKER_URL, { scope: "/" });
  registrations.set(container, registration);
  return registration;
}

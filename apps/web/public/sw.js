const CACHE_VERSION = "gemtrade-v1";
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const OFFLINE_URL = "/offline.html";
const PRECACHE_URLS = [OFFLINE_URL, "/manifest.webmanifest", "/icons/icon-192.png"];
const DEFAULT_TITLE = "GemTrade";
const DEFAULT_URL = "/notifications";

function parsePushPayload(data) {
  if (!data) {
    return { title: DEFAULT_TITLE, body: "", url: DEFAULT_URL };
  }
  try {
    const parsed = data.json();
    const title =
      typeof parsed.title === "string" && parsed.title.length > 0 ? parsed.title : DEFAULT_TITLE;
    const body = typeof parsed.body === "string" ? parsed.body : "";
    const url =
      typeof parsed.url === "string" && parsed.url.length > 0 ? parsed.url : DEFAULT_URL;
    return { title, body, url };
  } catch {
    return { title: DEFAULT_TITLE, body: data.text(), url: DEFAULT_URL };
  }
}

self.addEventListener("push", (event) => {
  const payload = parsePushPayload(event.data);
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      data: { url: payload.url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data;
  const targetUrl =
    data && typeof data.url === "string" && data.url.length > 0 ? data.url : DEFAULT_URL;
  const resolvedUrl = new URL(targetUrl, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          if (client.url === resolvedUrl && "focus" in client) {
            return client.focus();
          }
        }
        return self.clients.openWindow(resolvedUrl);
      }),
  );
});

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(PRECACHE_URLS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => !key.startsWith(CACHE_VERSION)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// Static files: network first so an online user never sees a stale shell; the cached copy is
// only an offline fallback. Fire-and-forget cache fill: a failed put only loses the fallback.
function networkFirst(request) {
  return fetch(request)
    .then((response) => {
      if (response.ok) {
        const copy = response.clone();
        void caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
      }
      return response;
    })
    .catch(() => caches.match(request).then((hit) => hit ?? Response.error()));
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  // BR-145: prices, orders and account data are never served from a cache.
  if (url.pathname.startsWith("/api/") || url.pathname === "/ws") return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)));
    return;
  }
  event.respondWith(networkFirst(request));
});

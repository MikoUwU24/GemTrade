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

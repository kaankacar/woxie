// Woxie's service worker. It only shows notifications, and counts them on the app icon.
//
// It has no fetch handler and caches no pages, so every page load and every deploy comes
// straight from the network. (An earlier worker cached the app, and phones kept running an
// old version after each deploy. This one replaces it and removes what it left behind.)
// One small cache entry holds the badge count. The app clears it when it opens.

const BADGE_CACHE = "woxie-badge";
const BADGE_KEY = "/badge-count";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

/** Adds one to the number on the Home Screen icon. Skipped while Woxie is open on screen. */
async function bumpBadge() {
  if (!("setAppBadge" in self.navigator)) return;
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (windows.some((client) => client.visibilityState === "visible")) return;
  const cache = await caches.open(BADGE_CACHE);
  const stored = await cache.match(BADGE_KEY);
  const count = (stored ? Number(await stored.text()) || 0 : 0) + 1;
  await cache.put(BADGE_KEY, new Response(String(count)));
  await self.navigator.setAppBadge(count);
}

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    message = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    (async () => {
      // The notification first: iPhone stops push for a site that gets one and shows nothing.
      await self.registration.showNotification(message.title || "Woxie", {
        body: message.body || "",
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        tag: message.tag,
        data: { url: message.url || "/" },
      });
      await bumpBadge().catch(() => undefined);
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if ("focus" in client) {
          await client.focus();
          if ("navigate" in client) await client.navigate(url).catch(() => undefined);
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});

// Pages from older builds load this file. It now registers the notification-only worker,
// which replaces any older worker and clears its cache.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
}

/**
 * The number on the Home Screen icon. The service worker (public/sw.js) adds one for each
 * notification that arrives while Woxie is closed. Opening Woxie clears it.
 */
const BADGE_CACHE = "woxie-badge";

type BadgeNavigator = Navigator & { clearAppBadge?: () => Promise<void> };

export function clearBadge(): void {
  try {
    void (navigator as BadgeNavigator).clearAppBadge?.().catch(() => undefined);
  } catch {
    // No badge on this browser.
  }
  try {
    if ("caches" in window) void caches.delete(BADGE_CACHE).catch(() => undefined);
  } catch {
    // Storage is blocked: the worker starts its count again from what it has.
  }
}

clearBadge();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") clearBadge();
});

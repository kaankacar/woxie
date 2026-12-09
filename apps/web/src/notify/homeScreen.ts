/**
 * Adding Woxie to the Home Screen. Android and desktop Chrome offer a real install prompt.
 * iPhone has none: Safari's Share menu does it, and the app shows the steps.
 */
import { create } from "zustand";

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** True when Woxie runs from the Home Screen, not in a browser tab. */
export const isStandalone = (): boolean =>
  window.matchMedia?.("(display-mode: standalone)").matches === true ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

export const isIOS = (): boolean =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/**
 * True inside another app's browser, such as Varial or LOBSTR. Those can't add a page to the
 * Home Screen, so the page must be opened in Safari first.
 */
export const inAppBrowser = (): boolean => {
  if ((window as unknown as { stellar?: unknown }).stellar) return true;
  const agent = navigator.userAgent;
  if (/lobstr/i.test(agent)) return true;
  // On iPhone, Safari says "Safari/" in its user agent. An app's web view does not.
  return isIOS() && !/Safari\//.test(agent);
};

/** The browser's install prompt, when it offers one. */
export const useInstallPrompt = create<{ event: InstallPromptEvent | null }>(() => ({ event: null }));

window.addEventListener("beforeinstallprompt", (event) => {
  // Keep the prompt for the button instead of the browser's own bar.
  event.preventDefault();
  useInstallPrompt.setState({ event: event as InstallPromptEvent });
});
window.addEventListener("appinstalled", () => useInstallPrompt.setState({ event: null }));

/** Shows the browser's install prompt. False when there is none, or the user said no. */
export async function promptInstall(): Promise<boolean> {
  const event = useInstallPrompt.getState().event;
  if (!event) return false;
  await event.prompt();
  const choice = await event.userChoice;
  useInstallPrompt.setState({ event: null });
  return choice.outcome === "accepted";
}

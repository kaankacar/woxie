import webpush from "web-push";
import { type Device, markSent, removeDevice } from "./store.js";

/** What the service worker shows. `url` opens when the user taps the notification. */
export interface PushMessage {
  title: string;
  body: string;
  url?: string;
  /** A notification with the same tag replaces the earlier one. */
  tag?: string;
}

/** A device that fails this many times in a row is dropped. */
const MAX_FAILURES = 10;

export const vapidPublicKey = () => process.env.VAPID_PUBLIC_KEY ?? null;
export const pushConfigured = () => Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);

let configured = false;
function configure(): void {
  if (configured) return;
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) throw new Error("Push is not set up on the backend.");
  // The push services want a contact. A web address works, so no email is needed.
  webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "https://woxie.vercel.app", publicKey, privateKey);
  configured = true;
}

/** Sends one notification. Returns false when the device did not get it. A device that is gone is removed. */
export async function sendPush(device: Device, message: PushMessage): Promise<boolean> {
  configure();
  try {
    await webpush.sendNotification(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      JSON.stringify(message),
      // A reminder that arrives a day late is no use.
      { TTL: 12 * 3600, urgency: "high" },
    );
    await markSent(device.id, true);
    return true;
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    // 404 and 410: the user turned notifications off or removed the app. The subscription is dead.
    if (status === 404 || status === 410 || device.failures + 1 >= MAX_FAILURES) {
      await removeDevice(device.id);
    } else {
      await markSent(device.id, false);
    }
    console.warn(`[push] send failed (${status ?? "no status"}): ${String((err as Error).message ?? err).slice(0, 200)}`);
    return false;
  }
}

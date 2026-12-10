/**
 * Notifications on this device: the push subscription, and the alerts the backend checks.
 * Alerts belong to the device. A random token, kept here, proves which device asks.
 */
import { create } from "zustand";
import { isIOS, isStandalone } from "./homeScreen";

export type PushState = "loading" | "on" | "off" | "denied" | "needs-home-screen" | "unsupported";

export interface AlertView {
  id: number;
  kind: "price" | "balance" | "reminder" | "summary";
  /** The wallet a balance alert or a morning report is for. */
  account: string | null;
  label: string;
  active: boolean;
  nextAt: string | null;
  lastValue: number | null;
  lastFiredAt: string | null;
}

const TOKEN_KEY = "woxie:device-token";
let memoryToken: string | null = null;

/** This device's token. Made once; the backend keeps only its hash. */
function deviceToken(): string {
  try {
    const stored = localStorage.getItem(TOKEN_KEY);
    if (stored) return stored;
  } catch {
    // Storage is blocked: the token lasts for this page only.
  }
  memoryToken ??= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  try {
    localStorage.setItem(TOKEN_KEY, memoryToken);
  } catch {
    // See above.
  }
  return memoryToken;
}

async function call<T>(path: string, body?: Record<string, unknown>): Promise<T> {
  const response = await fetch(`/api/notify${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify({ token: deviceToken(), ...body }) : undefined,
  });
  const result = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !result) throw new Error(result?.error ?? `The server answered ${response.status}.`);
  return result;
}

const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (existing) return existing;
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  return navigator.serviceWorker.ready;
}

/** Set once this page has sent its subscription to the backend. */
let synced = false;

/** What this device can do now. When it is on, the backend gets the subscription once per page load (it may have changed). */
async function readState(): Promise<PushState> {
  if (!pushSupported()) return isIOS() && !isStandalone() ? "needs-home-screen" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (Notification.permission !== "granted") return "off";
  const existing = await navigator.serviceWorker.getRegistration("/");
  const subscription = await existing?.pushManager.getSubscription();
  if (!subscription) return "off";
  if (!synced) {
    synced = true;
    await call("/device", { subscription: subscription.toJSON() }).catch(() => (synced = false));
  }
  return "on";
}

interface Notify {
  state: PushState;
  alerts: AlertView[];
  refresh(): Promise<void>;
  /** Asks for permission and subscribes. Call it from a tap: iPhone asks only then. */
  enable(): Promise<void>;
  disable(): Promise<void>;
  test(): Promise<void>;
  addAlert(alert: unknown): Promise<AlertView>;
  removeAlert(id: number): Promise<void>;
  /** Checks this device's alerts now. Returns how many notifications went out. */
  checkNow(): Promise<number>;
}

/**
 * Counts changes the user makes (turn on, turn off, add, remove). A refresh that started before
 * one of them is out of date when it ends, and must not write over the newer state.
 */
let changes = 0;

export const useNotify = create<Notify>((set, get) => ({
  state: "loading",
  alerts: [],

  async refresh() {
    const started = changes;
    const state = await readState().catch(() => "off" as const);
    const alerts = await call<{ alerts: AlertView[] }>("/alerts/list", {})
      .then((result) => result.alerts)
      .catch(() => get().alerts);
    if (started === changes) set({ state, alerts });
  },

  async enable() {
    if (!pushSupported()) throw new Error(isIOS() ? "Add Woxie to your Home Screen first. iPhone shows notifications only there." : "This browser can't show notifications.");
    changes += 1;
    // First, before anything else is awaited: iPhone shows the question only during a tap.
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      set({ state: permission === "denied" ? "denied" : "off" });
      throw new Error(permission === "denied" ? "Notifications are blocked. Allow them for Woxie in your settings." : "Notifications were not allowed.");
    }
    const [worker, config] = await Promise.all([registration(), call<{ enabled: boolean; publicKey: string | null }>("/config")]);
    if (!config.enabled || !config.publicKey) throw new Error("Notifications are not set up on the server yet.");
    const options = { userVisibleOnly: true, applicationServerKey: keyBytes(config.publicKey) };
    let subscription: PushSubscription;
    try {
      subscription = (await worker.pushManager.getSubscription()) ?? (await worker.pushManager.subscribe(options));
    } catch {
      // A subscription made with another server key: start over.
      await (await worker.pushManager.getSubscription())?.unsubscribe();
      subscription = await worker.pushManager.subscribe(options);
    }
    await call("/device", { subscription: subscription.toJSON() });
    set({ state: "on" });
    await get().refresh();
  },

  async disable() {
    changes += 1;
    const existing = await navigator.serviceWorker?.getRegistration("/");
    await (await existing?.pushManager.getSubscription())?.unsubscribe();
    await call("/device/remove", {}).catch(() => undefined);
    set({ state: "off", alerts: [] });
  },

  async test() {
    await call("/test", {});
  },

  async addAlert(alert) {
    changes += 1;
    const { alert: saved } = await call<{ alert: AlertView }>("/alerts", { alert });
    set({ alerts: [saved, ...get().alerts] });
    return saved;
  },

  async removeAlert(id) {
    changes += 1;
    await call("/alerts/remove", { id });
    set({ alerts: get().alerts.filter((alert) => alert.id !== id) });
  },

  async checkNow() {
    const { sent } = await call<{ sent: number }>("/check", {});
    await get().refresh();
    return sent;
  },
}));

/** The next 08:00 on this phone's clock, as an ISO time. */
export const nextMorning = (hour = 8): string => {
  const at = new Date();
  at.setHours(hour, 0, 0, 0);
  if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1);
  return at.toISOString();
};

/** The time zone alerts are set in. */
export const timeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

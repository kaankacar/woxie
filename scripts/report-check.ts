// The morning KALE report and the app icon badge, in headless Chrome on the dev server (or APP_URL):
// a device turns notifications on and asks for the report of a mainnet wallet that farms with
// KaleFail Tractor, "Check now" sends it while Woxie is closed, the worker shows it and counts it
// on the icon, a second check sends nothing, and opening Woxie clears the count.
// Reads the wallet's farming; changes nothing on chain. Removes its device at the end.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const ORIGIN = process.env.APP_URL ?? "http://localhost:5173";
/** A mainnet wallet with KaleFail Tractor on. REPORT_ACCOUNT picks another. */
const ACCOUNT = process.env.REPORT_ACCOUNT ?? "CCN6G6WKKFDWEEVUSBXIZFEGUPTAJY2VVGNDKYTUT5YVRGJLCMVPSIYS";

let failures = 0;
const ok = (text: string) => console.log(`  ✓ ${text}`);
const bad = (text: string) => {
  failures += 1;
  console.log(`  ✗ ${text}`);
};
const step = (text: string) => console.log(`\n▸ ${text}`);

// Chrome turns push off in incognito-like contexts, so this uses a real (throwaway) profile.
const profile = mkdtempSync(join(tmpdir(), "woxie-report-"));
const executablePath = process.env.CHROME_PATH;
const context = await chromium.launchPersistentContext(profile, {
  ...(executablePath ? { executablePath } : { channel: "chrome" }),
  headless: true,
  viewport: { width: 390, height: 844 },
});
await context.grantPermissions(["notifications"], { origin: ORIGIN });
const page = context.pages()[0] ?? (await context.newPage());
page.on("pageerror", (error) => console.log("  [page error]", String(error).slice(0, 300)));

let token = "";
const api = async <T>(path: string, body: Record<string, unknown>): Promise<T> => {
  const response = await fetch(`${ORIGIN}/api/notify${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, ...body }),
  });
  const result = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
};

/** The notifications on screen and the badge count, read from a page that does not run the app. */
async function workerState(): Promise<{ shown: string[]; badge: number | null }> {
  await page.goto(`${ORIGIN}/manifest.webmanifest`);
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    const shown = registration ? (await registration.getNotifications()).map((item) => `${item.title} | ${item.body}`) : [];
    const stored = await (await caches.open("woxie-badge")).match("/badge-count");
    return { shown, badge: stored ? Number(await stored.text()) : null };
  });
}

try {
  step("Turn notifications on (as Settings does)");
  await page.goto(ORIGIN);
  token = await page.evaluate(async () => {
    const value = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    localStorage.setItem("woxie:device-token", value);
    return value;
  });
  const subscription = await page.evaluate(async () => {
    const config = await (await fetch("/api/notify/config")).json();
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    const worker = await navigator.serviceWorker.ready;
    const key = config.publicKey.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(key + "=".repeat((4 - (key.length % 4)) % 4)), (c) => c.charCodeAt(0));
    return (await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes })).toJSON();
  });
  await api("/device", { subscription });
  ok("subscribed");

  step("Turn the morning report on (the request the Settings switch sends)");
  const alert = { kind: "summary", account: ACCOUNT, network: "mainnet", at: new Date().toISOString(), timeZone: "Europe/Istanbul" };
  const first = await api<{ alert: { id: number; label: string; account: string } }>("/alerts", { alert });
  ok(`${first.alert.label} (#${first.alert.id})`);
  const again = await api<{ alert: { id: number } }>("/alerts", { alert });
  if (again.alert.id === first.alert.id) ok("a second tap does not make a second report");
  else bad(`a second report was made (#${again.alert.id})`);
  const refused = await api("/alerts", { alert: { ...alert, network: "testnet" } }).then(
    () => "accepted",
    (err: Error) => err.message,
  );
  if (refused !== "accepted") ok(`testnet refused: ${refused}`);
  else bad("a testnet report was accepted");

  step("Woxie is closed; Check now sends the report");
  await page.goto("about:blank");
  const sent = await api<{ sent: number }>("/check", {});
  if (sent.sent === 1) ok("1 notification sent");
  else bad(`sent ${sent.sent}`);
  await page.waitForTimeout(6_000);
  let state = await workerState();
  const report = state.shown.find((text) => text.startsWith("Morning KALE report"));
  if (report && /KaleFail Tractor/.test(report)) ok(`shown: ${report}`);
  else bad(`not shown: ${JSON.stringify(state.shown)}`);
  if (state.badge === 1) ok("the icon badge counts 1");
  else bad(`badge count ${state.badge}`);

  step("The report goes once a day");
  const second = await api<{ sent: number }>("/check", {});
  if (second.sent === 0) ok("a second check sends nothing");
  else bad(`a second check sent ${second.sent}`);
  const list = await api<{ alerts: { kind: string; nextAt: string | null; lastFiredAt: string | null }[] }>("/alerts/list", {});
  const saved = list.alerts.find((item) => item.kind === "summary");
  const nextIn = saved?.nextAt ? (new Date(saved.nextAt).getTime() - Date.now()) / 3600_000 : 0;
  if (saved?.lastFiredAt && nextIn > 23 && nextIn <= 24) ok(`next report in ${nextIn.toFixed(1)} h`);
  else bad(`next report: ${JSON.stringify(saved)}`);

  step("Opening Woxie clears the badge");
  await page.goto(ORIGIN);
  await page.waitForTimeout(2_000);
  state = await workerState();
  if (state.badge === null) ok("cleared");
  else bad(`badge count still ${state.badge}`);
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  if (token) await api("/device/remove", {}).catch(() => undefined);
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log(failures === 0 ? "\nREPORT CHECK PASSED" : `\nREPORT CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

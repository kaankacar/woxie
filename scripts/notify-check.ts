// Notifications, alerts, and reminders, in headless Chrome on the dev server (or APP_URL):
// the agent sets an alert while notifications are off, the card turns them on and saves it,
// Settings sends a test, "Check now" fires the alert, the agent sets and removes a reminder,
// and the service worker really shows the notifications.
// Needs `pnpm dev` running (or APP_URL with OWNER=passkey for a hosted build).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const ORIGIN = process.env.APP_URL ?? "http://localhost:5173";
const PASSKEY = process.env.OWNER === "passkey";
/** On Vercel the queue sends reminders on time and checks prices every 5 minutes, with no "Check now". */
const HOSTED = Boolean(process.env.APP_URL);
const LONG = 150_000;

let failures = 0;
const ok = (text: string) => console.log(`  ✓ ${text}`);
const bad = (text: string) => {
  failures += 1;
  console.log(`  ✗ ${text}`);
};
const step = (text: string) => console.log(`\n▸ ${text}`);

// Chrome turns push off in incognito-like contexts, so this uses a real (throwaway) profile.
const profile = mkdtempSync(join(tmpdir(), "woxie-notify-"));
// The system Chrome: Chrome for Testing has no working push service. CHROME_PATH picks another build.
const executablePath = process.env.CHROME_PATH;
const context = await chromium.launchPersistentContext(profile, {
  ...(executablePath ? { executablePath } : { channel: "chrome" }),
  headless: true,
  viewport: { width: 390, height: 844 },
});
await context.grantPermissions(["notifications"], { origin: ORIGIN });
const page = context.pages()[0] ?? (await context.newPage());
// Records whether Chrome offered its own install prompt (it does when the app is installable).
await context.addInitScript(() => {
  window.addEventListener("beforeinstallprompt", () => ((window as unknown as { offered: boolean }).offered = true));
});
page.on("pageerror", (error) => console.log("  [page error]", String(error).slice(0, 300)));
if (PASSKEY) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

const tab = (name: string) => page.locator(".tabbar").getByRole("link", { name, exact: true });

/** Titles of the notifications the service worker is showing now. */
const shown = () =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    return registration ? (await registration.getNotifications()).map((item) => `${item.title} | ${item.body}`) : [];
  });

async function waitShown(match: RegExp, timeoutMs = 30_000): Promise<string | null> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const found = (await shown()).find((text) => match.test(text));
    if (found) return found;
    await page.waitForTimeout(1_000);
  }
  return null;
}

async function ask(text: string): Promise<string> {
  // Settings has no tab bar. Its Back link returns to one.
  if (!(await page.locator(".tabbar").isVisible())) await page.getByRole("link", { name: "← Back" }).click();
  await tab("Agent").click();
  const before = await page.locator(".turn-agent, .alert-card, .turn-note").count();
  await page.getByLabel("Ask the agent").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.waitForFunction((count) => document.querySelectorAll(".turn-agent, .alert-card, .turn-note").length > count, before, { timeout: LONG });
  await page.waitForFunction(() => !document.querySelector(".thinking"), undefined, { timeout: LONG });
  return (await page.locator(".turn-agent").last().innerText()).replace(/\s+/g, " ");
}

async function openSettings(): Promise<void> {
  await page.goto(`${ORIGIN}/settings`);
  await page.locator("#notifications").waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => !document.querySelector("#notifications")?.textContent?.includes("Checking this device"), undefined, { timeout: 20_000 });
}

try {
  step("Log in");
  await page.goto(PASSKEY ? `${ORIGIN}/?owner=passkey` : `${ORIGIN}/?network=testnet&wallet=test`);
  await page.getByRole("button", { name: PASSKEY ? "Create wallet" : "Continue with Varial or LOBSTR" }).click({ timeout: 30_000 });
  await page.locator(".balance-meta", { hasText: "XLM" }).waitFor({ timeout: LONG });
  ok("wallet ready");

  step("Settings: the buttons sit side by side");
  await openSettings();
  const turnOn = page.getByRole("button", { name: "Turn on notifications" });
  const addHome = page.getByRole("button", { name: "Add to Home Screen" });
  if ((await turnOn.isVisible()) && (await addHome.isVisible())) ok('"Turn on notifications" and "Add to Home Screen" are shown');
  else bad("a notification button is missing");
  const a = await turnOn.boundingBox();
  const b = await addHome.boundingBox();
  if (a && b && Math.abs(a.y - b.y) < 4) ok("they share one row");
  else bad(`they are not on one row: ${JSON.stringify({ a, b })}`);
  const offered = await page.evaluate(() => (window as unknown as { offered?: boolean }).offered === true);
  if (offered) {
    // Its window would block this headless browser, so the button is not tapped here.
    ok("Chrome offers its own install prompt; the button uses it");
  } else {
    await addHome.click();
    await page.getByRole("dialog", { name: "Add to Home Screen" }).waitFor({ timeout: 10_000 });
    ok("Add to Home Screen opens the steps (this browser has no install prompt)");
    await page.getByRole("button", { name: "Done" }).click();
  }

  step("Agent: a price alert while notifications are off");
  let reply = await ask("Tell me when XLM is above $0.05");
  const card = page.locator(".alert-card").last();
  const cardText = (await card.innerText()).replace(/\s+/g, " ");
  if (/XLM above \$0\.05/.test(cardText) && /notifications are off/i.test(cardText)) ok(`card: ${cardText.slice(0, 120)}`);
  else bad(`unexpected card: ${cardText.slice(0, 200)} / agent: ${reply.slice(0, 160)}`);
  await card.getByRole("button", { name: "Turn on notifications" }).click();
  await card.getByText("Saved.").waitFor({ timeout: 60_000 });
  ok("the card turned notifications on and saved the alert");

  step("Settings: test notification, then Check now fires the alert");
  await openSettings();
  if (await page.getByRole("button", { name: "Send a test" }).isVisible()) ok("notifications are on");
  else bad("Settings does not show notifications as on");
  if (await page.locator("#alerts .row", { hasText: "XLM above $0.05" }).isVisible()) ok("the alert is in the list");
  else bad("the alert is not in the list");
  await page.getByRole("button", { name: "Send a test" }).click();
  await page.getByText("Sent. It should show up").waitFor({ timeout: 30_000 });
  const test = await waitShown(/notifications work/);
  if (test) ok(`shown: ${test}`);
  else bad("the test notification was not shown");
  await page.getByRole("button", { name: "Check now" }).click();
  await page.getByText(/Sent 1 notification|Nothing is due/).waitFor({ timeout: 30_000 });
  const fired = await waitShown(/XLM is above \$0\.05/);
  if (fired) ok(`shown: ${fired}`);
  else bad("the price alert was not shown");
  await page.reload();
  await page.locator("#alerts .row", { hasText: "XLM above $0.05" }).waitFor({ timeout: 20_000 });
  if (/Sent/.test(await page.locator("#alerts .row", { hasText: "XLM above $0.05" }).innerText())) ok("the alert is marked as sent");
  else bad("the alert is not marked as sent");

  step("Agent: a reminder in Turkish, then remove it");
  reply = await ask("Yarın sabah 9'da bana KALE'yi kontrol etmeyi hatırlat");
  const reminder = (await page.locator(".alert-card").last().innerText()).replace(/\s+/g, " ");
  if (/09:00/.test(reminder) && /Saved\./.test(reminder)) ok(`card: ${reminder.slice(0, 120)}`);
  else bad(`unexpected reminder card: ${reminder.slice(0, 200)} / agent: ${reply.slice(0, 160)}`);
  reply = await ask("Bu hatırlatmayı sil");
  if (await page.locator(".turn-note", { hasText: "Alert removed" }).isVisible()) ok(`removed. agent: ${reply.slice(0, 120)}`);
  else bad(`the reminder was not removed: ${reply.slice(0, 200)}`);

  step("Balance and gold alerts (Check now fires both)");
  reply = await ask("Tell me when my XLM balance is below 1000000");
  let card2 = (await page.locator(".alert-card").last().innerText()).replace(/\s+/g, " ");
  if (/XLM balance below 1,000,000/.test(card2) && /Saved\./.test(card2)) ok(`card: ${card2.slice(0, 100)}`);
  else bad(`unexpected balance card: ${card2.slice(0, 200)} / agent: ${reply.slice(0, 160)}`);
  reply = await ask("Altının onsu 100 doların üstündeyse haber ver");
  card2 = (await page.locator(".alert-card").last().innerText()).replace(/\s+/g, " ");
  if (/XAU above \$100/.test(card2) && /Saved\./.test(card2)) ok(`card: ${card2.slice(0, 100)}`);
  else bad(`unexpected gold card: ${card2.slice(0, 200)} / agent: ${reply.slice(0, 160)}`);
  await openSettings();
  await page.getByRole("button", { name: "Check now" }).click();
  await page.getByText(/Sent \d+ notification|Nothing is due/).waitFor({ timeout: 30_000 });
  const balanceShown = await waitShown(/XLM balance is below/);
  const goldShown = await waitShown(/XAU is above \$100/);
  if (balanceShown) ok(`shown: ${balanceShown}`);
  else bad("the balance alert was not shown");
  if (goldShown) ok(`shown: ${goldShown}`);
  else bad("the gold alert was not shown");

  step(HOSTED ? "The queue sends a reminder at its time (no Check now)" : "A reminder fires when its time comes");
  reply = await ask("Remind me in 2 minutes to stretch");
  const soon = (await page.locator(".alert-card").last().innerText()).replace(/\s+/g, " ");
  if (/Saved\./.test(soon)) ok(`card: ${soon.slice(0, 120)}`);
  else bad(`unexpected reminder card: ${soon.slice(0, 200)} / agent: ${reply.slice(0, 160)}`);
  // When it is due, from this device's alert list.
  const dueAt = await page.evaluate(async () => {
    const token = localStorage.getItem("woxie:device-token");
    const response = await fetch("/api/notify/alerts/list", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
    const { alerts } = (await response.json()) as { alerts: { kind: string; active: boolean; nextAt: string | null }[] };
    return alerts.find((alert) => alert.kind === "reminder" && alert.active)?.nextAt ?? null;
  });
  if (HOSTED) {
    const reminded = await waitShown(/^Reminder \| /, 240_000);
    const late = dueAt ? Math.round((Date.now() - new Date(dueAt).getTime()) / 1000) : null;
    if (reminded) ok(`shown by the queue: ${reminded} (seen ${late} s after its time, checked every second)`);
    else bad("the queue did not send the reminder within 4 minutes");
  } else {
    await page.waitForTimeout(Math.max(5_000, (dueAt ? new Date(dueAt).getTime() : Date.now() + 120_000) - Date.now() + 5_000));
    await openSettings();
    await page.getByRole("button", { name: "Check now" }).click();
    await page.getByText(/Sent \d+ notification|Nothing is due/).waitFor({ timeout: 30_000 });
    const reminded = await waitShown(/^Reminder \| /);
    if (reminded) ok(`shown: ${reminded}`);
    else bad("the reminder was not shown");
  }

  if (HOSTED) {
    step("The queue's 5-minute check fires a price alert (no Check now)");
    await ask("Tell me when BTC is above $1000");
    const tick = await waitShown(/BTC is above \$1,000/, 7 * 60_000);
    if (tick) ok(`shown by the 5-minute check: ${tick}`);
    else bad("the 5-minute check did not fire the price alert within 7 minutes");
  }

  step("Turn notifications off");
  await openSettings();
  await page.getByRole("button", { name: "Turn off" }).click();
  await page.getByText("Notifications are off.").waitFor({ timeout: 20_000 });
  const offButton = page.locator("#notifications").getByRole("button", { name: "Turn on notifications" });
  await offButton.waitFor({ timeout: 10_000 }).catch(() => undefined);
  if (await offButton.isVisible()) ok("off again, alerts removed");
  else bad(`notifications did not turn off: ${(await page.locator("#notifications").innerText()).replace(/\s+/g, " ")}`);
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/notify-failure.png`, fullPage: true }).catch(() => undefined);
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nNOTIFY CHECK PASSED" : `\nNOTIFY CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

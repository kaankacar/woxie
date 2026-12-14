// KaleFail Tractor through the real UI on mainnet, in headless Chrome: turn it on, then turn it off
// from a device whose agent key the wallet doesn't trust. On iPhone the Home Screen app is such a
// device: it has its own storage, so its own agent key. Here the test deletes the agent key instead.
// Spends no XLM: the relayer pays every fee. Needs `pnpm dev` running.
import { chromium } from "playwright-core";

const ORIGIN = process.env.APP_URL ?? "http://localhost:5173";
const LONG = 150_000;

let failures = 0;
const ok = (text: string) => console.log(`  ✓ ${text}`);
const bad = (text: string) => {
  failures += 1;
  console.log(`  ✗ ${text}`);
};
const step = (text: string) => console.log(`\n▸ ${text}`);

const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }) });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const page = await context.newPage();
page.on("pageerror", (error) => console.log("  [page error]", String(error).slice(0, 300)));

const kale = page.locator(".kale").first();
const tractorSwitch = kale.getByRole("switch", { name: "KaleFail Tractor" });
const tractorRow = kale.locator(".switch-row", { hasText: "KaleFail Tractor" });
const rowText = async () => (await tractorRow.innerText()).replace(/\s+/g, " ");

/** Waits until the switch shows the state and nothing is busy. */
async function settled(on: boolean): Promise<void> {
  await page.waitForFunction(
    `(() => { const s = document.querySelector('.kale [role=switch][aria-label="KaleFail Tractor"]'); return s && s.checked === ${on} && !s.disabled; })()`,
    undefined,
    { timeout: LONG },
  );
}

/**
 * Taps the switch until it shows the state. The public mainnet RPC refuses bursts now and then
 * ("Failed to fetch"), and the switch then stays as it was with the error under it, so tap again.
 */
async function toggle(on: boolean): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await tractorSwitch.click();
    const outcome = await page
      .waitForFunction(
        `(() => {
          const s = document.querySelector('.kale [role=switch][aria-label="KaleFail Tractor"]');
          if (s && s.checked === ${on} && !s.disabled) return "done";
          const alert = document.querySelector('.kale [role=alert]');
          return s && !s.disabled && alert ? alert.textContent : false;
        })()`,
        undefined,
        { timeout: LONG },
      )
      .then((handle) => handle.jsonValue() as Promise<string>);
    if (outcome === "done") return;
    if (attempt === 3) throw new Error(`the switch stayed: ${outcome}`);
    console.log(`  – try ${attempt}: ${outcome}, again`);
    await page.waitForTimeout(5_000);
  }
}

try {
  step("A new mainnet wallet with KALE Farm (developer device-key owner)");
  await page.goto(`${ORIGIN}/?network=mainnet&owner=device-key`);
  await page.getByRole("button", { name: "Create wallet" }).click({ timeout: 30_000 });
  await page.locator(".balance-amount").waitFor({ timeout: LONG });
  await page.getByRole("link", { name: /Farm KALE for free/ }).click();
  await page.locator(".app", { hasText: "KALE Farm" }).getByRole("button", { name: "Install" }).click({ timeout: 40_000 });
  await page.getByRole("dialog").waitFor({ timeout: 40_000 });
  await page.getByRole("button", { name: "Approve" }).click();
  await page.locator(".app", { hasText: "KALE Farm" }).getByRole("button", { name: "Remove" }).waitFor({ timeout: LONG });
  ok("KALE Farm is installed");

  step("Turn KaleFail Tractor on (one owner approval)");
  await page.goto(`${ORIGIN}/`);
  await tractorSwitch.waitFor({ timeout: LONG });
  await toggle(true);
  ok(await rowText());

  step("A device the wallet doesn't trust: delete this device's agent key and reload");
  await page.evaluate(`new Promise((resolve, reject) => {
    const open = indexedDB.open("agent-wallet-keys", 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("keys", "readwrite");
      tx.objectStore("keys").delete("session:mainnet");
      tx.oncomplete = () => { open.result.close(); resolve(true); };
      tx.onerror = () => reject(tx.error);
    };
  })`);
  await page.reload();
  await tractorSwitch.waitFor({ timeout: LONG });
  await settled(true);
  ok("the switch shows the tractor is on");

  step("Turn it off from here: the owner removes the tractor's permission");
  await toggle(false);
  ok(`off: ${await rowText()}`);

  step("KALE Farm stays installed, and the server reads the tractor as off");
  await page.reload();
  await tractorSwitch.waitFor({ timeout: LONG });
  await settled(false);
  if ((await kale.count()) === 1) ok(`after a reload: ${await rowText()}`);
  else bad("the KALE card is gone");
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
  await page.screenshot({ path: "/tmp/tractor-ui-failure.png" }).catch(() => undefined);
} finally {
  await browser.close();
}
console.log(failures === 0 ? "\nTRACTOR UI CHECK PASSED" : `\nTRACTOR UI CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

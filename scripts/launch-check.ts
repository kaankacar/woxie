// The phone touches, in headless Chrome on the dev server (or APP_URL):
//  - the launch animation from the Home Screen (frames saved to FRAMES_DIR), a tap skips it,
//    and it does not play in a browser, on the first start, or with Reduce Motion;
//  - "Share address" on Receive opens the share sheet with the address and the exchange warning;
//  - the login offers Varial only, and the WalletConnect modal lists Varial only.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, chromium } from "playwright-core";

const ORIGIN = process.env.APP_URL ?? "http://localhost:5173";
const FRAMES_DIR = process.env.FRAMES_DIR ?? mkdtempSync(join(tmpdir(), "woxie-launch-"));
const LONG = 150_000;

let failures = 0;
const ok = (text: string) => console.log(`  ✓ ${text}`);
const bad = (text: string) => {
  failures += 1;
  console.log(`  ✗ ${text}`);
};
const step = (text: string) => console.log(`\n▸ ${text}`);

const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }) });
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 };

/** A context that looks like Woxie opened from the Home Screen. */
async function homeScreen(options: { introPlayed: boolean; reducedMotion?: boolean }): Promise<BrowserContext> {
  const context = await browser.newContext({ ...phone, reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
  // A string, not a function: tsx adds helpers to functions that the page does not have.
  await context.addInitScript(
    `Object.defineProperty(Navigator.prototype, "standalone", { get() { return true; }, configurable: true });` +
      (options.introPlayed ? `localStorage.setItem("aw:intro-played", "1");` : `localStorage.removeItem("aw:intro-played");`),
  );
  return context;
}

const launchGone = (context: BrowserContext) => context.pages()[0].evaluate(() => document.getElementById("launch") === null);

try {
  step("Home Screen: the voxels drop in, then the app shows");
  {
    const context = await homeScreen({ introPlayed: true });
    const page = await context.newPage();
    mkdirSync(FRAMES_DIR, { recursive: true });
    await page.goto(ORIGIN, { waitUntil: "commit" });
    await page.waitForSelector("#launch .drop", { state: "attached", timeout: 30_000 });
    const started = Date.now();
    const voxels = await page.locator("#launch-core .drop").count();
    const dots = await page.locator("#launch-dot .drop").count();
    if (voxels === 27 && dots === 1) ok("27 voxels and the dot are placed");
    else bad(`placed ${voxels} voxels and ${dots} dots`);
    let gone = -1;
    for (let frame = 0; Date.now() - started < 1_800; frame++) {
      const at = Date.now() - started;
      if (await page.evaluate(() => document.getElementById("launch") === null)) {
        gone = at;
        break;
      }
      await page.screenshot({ path: join(FRAMES_DIR, `frame-${String(frame).padStart(2, "0")}-${at}ms.png`) });
    }
    if (gone > 0 && gone < 1_500) ok(`the app shows after ${gone} ms`);
    else bad(`the launch screen was still there after ${Date.now() - started} ms`);
    console.log(`    frames: ${FRAMES_DIR}`);
    await context.close();
  }

  step("A tap skips it");
  {
    const context = await homeScreen({ introPlayed: true });
    const page = await context.newPage();
    await page.goto(ORIGIN, { waitUntil: "commit" });
    await page.waitForSelector("#launch .drop", { state: "attached", timeout: 30_000 });
    const tapped = Date.now();
    await page.mouse.click(195, 300);
    await page.waitForFunction(() => document.getElementById("launch") === null, undefined, { timeout: 2_000 }).catch(() => undefined);
    const after = Date.now() - tapped;
    if (await launchGone(context)) ok(`gone ${after} ms after the tap`);
    else bad("still there after a tap");
    await context.close();
  }

  for (const [label, options] of [
    ["Not on the first start (the onboarding intro plays then)", { introPlayed: false }],
    ["Not with Reduce Motion", { introPlayed: true, reducedMotion: true }],
  ] as const) {
    step(label);
    const context = await homeScreen(options);
    const page = await context.newPage();
    await page.goto(ORIGIN);
    await page.waitForTimeout(300);
    const voxels = await page.locator("#launch .drop").count();
    if ((await launchGone(context)) && voxels === 0) ok("no launch animation");
    else bad("the launch animation ran");
    await context.close();
  }

  step("Not in a browser");
  {
    // Safari on an iPhone: the WalletConnect modal shows its phone view, a list of wallets to open.
    const context = await browser.newContext({
      ...phone,
      isMobile: true,
      hasTouch: true,
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
    });
    const page = await context.newPage();
    await page.goto(ORIGIN);
    if (await launchGone(context)) ok("no launch screen");
    else bad("the launch screen is in a browser tab");

    step("Login: Varial only");
    await page.getByRole("button", { name: "Continue with Varial" }).click({ timeout: 30_000 });
    const sheet = page.getByRole("dialog");
    await sheet.getByText("Varial on your phone").waitFor({ timeout: 30_000 });
    const picker = (await sheet.innerText()).replace(/\s+/g, " ");
    if (!/lobstr|extension/i.test(picker)) ok(`picker: ${picker}`);
    else bad(`picker: ${picker}`);

    step("The WalletConnect modal lists Varial only");
    await sheet.getByRole("button", { name: /Varial on your phone/ }).click();
    await page.locator("w3m-modal, appkit-modal").first().waitFor({ state: "attached", timeout: 30_000 });
    await page.waitForTimeout(5_000);
    await page.screenshot({ path: join(FRAMES_DIR, "walletconnect-modal.png") });
    // The modal is web components inside shadow roots: read all their text. A string, not a function (see above).
    const text = (await page.evaluate(`(() => {
      const parts = [];
      const walk = (root) => {
        for (const element of Array.from(root.querySelectorAll("*"))) {
          if (element.shadowRoot) walk(element.shadowRoot);
          if (element.children.length === 0 && element.textContent && element.textContent.trim()) parts.push(element.textContent.trim());
        }
      };
      walk(document);
      return parts.join(" | ");
    })()`)) as string;
    // "All Wallets" is the title of the modal's list view. The wallets are the cards under it.
    const others = ["MetaMask", "Trust Wallet", "LOBSTR", "Rainbow", "Coinbase", "Freighter", "xBull", "Albedo"].filter((name) =>
      text.includes(name),
    );
    if (text.includes("Varial") && others.length === 0) ok("Varial is the only wallet in the modal");
    else bad(`modal shows: ${others.join(", ") || "no Varial"} | ${text.slice(0, 300)}`);
    await context.close();
  }

  step("Receive: Share address");
  // The stand-in test wallet exists only on the dev server.
  if (process.env.APP_URL) console.log("  – skipped on a hosted build (no test wallet there)");
  else {
    const context = await browser.newContext(phone);
    await context.addInitScript(`navigator.share = async function (data) { window.shared = data; };`);
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/?network=testnet&wallet=test`);
    await page.getByRole("button", { name: "Continue with Varial" }).click({ timeout: 30_000 });
    await page.locator(".balance-meta", { hasText: "XLM" }).waitFor({ timeout: LONG });
    await page.goto(`${ORIGIN}/receive`);
    const address = (await page.getByTestId("address").innerText()).trim();
    await page.getByRole("button", { name: "Share address" }).click();
    const shared = await page.evaluate(() => (window as unknown as { shared?: ShareData }).shared ?? null);
    if (shared?.text?.includes(address) && /not from an exchange/.test(shared.text)) ok(`shared: ${shared.text.replace(/\n+/g, " / ")}`);
    else bad(`shared: ${JSON.stringify(shared)}`);
    await context.close();
  }
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
} finally {
  await browser.close();
}
if (!process.env.FRAMES_DIR) rmSync(FRAMES_DIR, { recursive: true, force: true });
console.log(failures === 0 ? "\nLAUNCH CHECK PASSED" : `\nLAUNCH CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

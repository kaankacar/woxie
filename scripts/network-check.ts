// The app follows the wallet's network, with no switch: a wallet on mainnet logs in on mainnet.
// A stand-in wallet (dev server only) says which network it is on. Needs `pnpm dev` running.
import { chromium } from "playwright-core";

const ORIGIN = process.env.APP_URL ?? "http://localhost:5173";
const LONG = 150_000;

let failures = 0;
const ok = (text: string) => console.log(`  ✓ ${text}`);
const bad = (text: string) => {
  failures += 1;
  console.log(`  ✗ ${text}`);
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [start, wallet, expected] of [
    ["testnet", "mainnet", "Mainnet"],
    ["mainnet", "testnet", "Testnet"],
  ] as const) {
    console.log(`\n▸ The page starts on ${start}, the wallet is on ${wallet}`);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    page.on("pageerror", (error) => console.log("  [page error]", String(error).slice(0, 300)));
    await page.goto(`${ORIGIN}/?network=${start}&wallet=test&walletNetwork=${wallet}`);
    await page.getByRole("button", { name: "Continue with Varial or LOBSTR" }).click({ timeout: 30_000 });
    // The page reloads onto the wallet's network and finishes the login there.
    const pill = page.locator(".net-pill");
    await pill.waitFor({ timeout: LONG });
    const shown = (await pill.innerText()).replace("▾", "").trim();
    if (shown === expected) ok(`logged in on ${shown} with no network choice`);
    else bad(`expected ${expected}, the home screen shows ${shown}`);
    await page.locator(".tabbar").getByRole("link", { name: "Apps", exact: true }).click();
    await page.locator(".app", { hasText: wallet === "mainnet" ? "KALE Farm" : "Guestbook" }).waitFor({ timeout: 30_000 });
    const names = (await page.locator(".app-name").allInnerTexts()).map((name) => name.replace(/\s+/g, " ").trim()).join(" | ");
    if (wallet === "mainnet" ? /KALE Farm/.test(names) && !/Guestbook/.test(names) : /Guestbook/.test(names) && !/KALE/.test(names)) {
      ok(`apps of ${expected}: ${names}`);
    } else bad(`apps: ${names}`);
    await context.close();
  }
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
} finally {
  await browser.close();
}
console.log(failures === 0 ? "\nNETWORK CHECK PASSED" : `\nNETWORK CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

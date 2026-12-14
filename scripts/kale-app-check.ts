// KALE Farm through the real UI on mainnet, in headless Chrome:
// create a wallet (developer device-key owner), install KALE Farm, farm a round with one tap,
// ask the agent for a second round, and wait for the first harvest.
// Spends no XLM: the relayer pays every fee and the plant stakes nothing. Needs `pnpm dev` running.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const ORIGIN = process.env.APP_URL ?? "http://localhost:5173";
const SHOTS = process.env.SHOTS_DIR;
const LONG = 150_000;
const BLOCK = 6 * 60_000;

let failures = 0;
const ok = (text: string) => console.log(`  ✓ ${text}`);
const bad = (text: string) => {
  failures += 1;
  console.log(`  ✗ ${text}`);
};
const step = (text: string) => console.log(`\n▸ ${text}`);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const page = await context.newPage();
page.on("pageerror", (error) => console.log("  [page error]", String(error).slice(0, 300)));
page.on("console", (message) => {
  if (message.type() === "error") console.log("  [console error]", message.text().slice(0, 200));
});

/** A link in the bottom tab bar. */
const tab = (name: string) => page.locator(".tabbar").getByRole("link", { name, exact: true });

const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

try {
  step("Create a mainnet wallet (developer device-key owner)");
  await page.goto(`${ORIGIN}/?network=mainnet&owner=device-key`);
  await page.getByRole("button", { name: "Create wallet" }).click({ timeout: 30_000 });
  await page.locator(".balance-amount").waitFor({ timeout: LONG });
  const network = await page.locator(".net-pill").innerText();
  if (/Mainnet/.test(network)) ok(`home on mainnet: ${network}`);
  else bad(`not on mainnet: ${network}`);

  step("Install KALE Farm: no payments, one approval");
  await page.getByRole("link", { name: /Farm KALE for free/ }).click();
  await page.locator(".app").first().waitFor({ timeout: 30_000 });
  const names =(await page.locator(".app-name").allInnerTexts()).map((name) => name.replace(/\s+/g, " ").trim());
  if (names.length === 1 && names[0].includes("KALE Farm")) ok("KALE Farm is the only app on mainnet");
  else bad(`mainnet apps: ${names.join(" | ")}`);
  if ((await page.getByRole("link", { name: "Publish" }).count()) === 0) ok("no Publish link on mainnet");
  else bad("Publish is offered on mainnet");
  await page.locator(".app", { hasText: "KALE Farm" }).getByRole("button", { name: "Install" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.waitFor({ timeout: 40_000 });
  const sheetText = await sheet.innerText();
  if (/It can't spend any of your funds/.test(sheetText)) ok("the permission sheet says it can spend nothing");
  else bad(`sheet text: ${sheetText.replace(/\s+/g, " ").slice(0, 200)}`);
  await shot("kale-permission");
  await page.getByRole("button", { name: "Approve" }).click();
  await page.locator(".app", { hasText: "KALE Farm" }).getByRole("button", { name: "Remove" }).waitFor({ timeout: LONG });
  ok("installed");
  await tab("Home").click();

  step("Farm a round with one tap");
  const card = page.locator(".kale").first();
  await card.getByRole("button", { name: "Farm a round" }).click();
  await card.locator(".kale-status", { hasText: /Hashing|Waiting/ }).waitFor({ timeout: LONG });
  if (await card.locator(".kale-status", { hasText: "Waiting" }).count()) {
    ok("the block was about to close; waiting for a fresh one");
    await card.locator(".kale-status", { hasText: "Hashing" }).waitFor({ timeout: BLOCK });
  }
  ok(`planted: ${(await card.innerText()).replace(/\s+/g, " ").slice(0, 160)}`);
  await page.waitForTimeout(20_000);
  await shot("kale-hashing");
  await card.getByRole("button", { name: "Send the work now" }).click();
  await card.locator(".kale-status", { hasText: /Worked block|did not|refused|not accepted/ }).waitFor({ timeout: LONG });
  const worked = (await card.locator(".kale-status").first().innerText()).trim();
  if (/^Worked block \d+ with \d+ zeros$/.test(worked)) ok(worked);
  else bad(`work step: ${worked}`);

  step("Ask the agent for another round");
  await tab("Agent").click();
  await page.getByLabel("Ask the agent").fill("Farm a round of KALE for me");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const plan = page.locator(".plan").first();
  await plan.waitFor({ timeout: BLOCK + LONG });
  const planText = (await plan.innerText()).replace(/\s+/g, " ");
  if (/Use KALE Farm: plant/.test(planText)) ok(`plan: ${planText.slice(0, 120)}`);
  else bad(`plan: ${planText}`);
  const threadCard = page.locator(".thread .kale");
  await threadCard.waitFor({ timeout: LONG });
  await page.waitForFunction(() => !document.querySelector(".thinking"), undefined, { timeout: LONG });
  ok(`agent: ${(await page.locator(".turn-agent").last().innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
  await threadCard.getByRole("button", { name: "Send the work now" }).click({ timeout: LONG });
  await threadCard.locator(".kale-status", { hasText: /Worked block|did not|refused|not accepted/ }).waitFor({ timeout: LONG });
  ok((await threadCard.locator(".kale-status").first().innerText()).trim());
  await shot("kale-agent");

  step("The first block closed, so the wallet harvests it on its own");
  await threadCard.locator(".kale-detail", { hasText: "Last harvest" }).waitFor({ timeout: BLOCK });
  ok((await threadCard.locator(".kale-detail", { hasText: "Last harvest" }).innerText()).trim());
  const balance = (await threadCard.locator(".kale-balance").innerText()).trim();
  // A round's share can round down to 0 when other farmers staked a lot. The harvest itself is the check.
  if (/^[\d.,]+ KALE$/.test(balance)) ok(`the wallet holds ${balance}`);
  else bad(`KALE balance: ${balance}`);

  step("Autofarm (the tractor): the next round starts with no tap");
  await tab("Home").click();
  const home = page.locator(".kale").first();
  await home.getByRole("switch", { name: "Autofarm" }).check();
  ok("Autofarm on");
  await home.locator(".kale-status", { hasText: /Hashing/ }).waitFor({ timeout: BLOCK });
  ok(`autofarm planted: ${(await home.locator(".kale-status").first().innerText()).trim()}`);
  await page.waitForTimeout(15_000);
  await home.getByRole("button", { name: "Send the work now" }).click();
  await home.locator(".switch-row b", { hasText: /Autofarm · 1 round/ }).waitFor({ timeout: LONG });
  ok((await home.locator(".kale-status").first().innerText()).trim());
  if ((await home.getByRole("button", { name: "Farm a round" }).count()) === 0) ok("the manual button is hidden while Autofarm runs");
  else bad("the manual button is still shown");
  await shot("kale-autofarm");
  await page.reload();
  await page.locator(".kale").first().getByRole("switch", { name: "Autofarm" }).waitFor({ timeout: 60_000 });
  if (await page.locator(".kale").first().getByRole("switch", { name: "Autofarm" }).isChecked()) ok("Autofarm is still on after a reload");
  else bad("Autofarm turned off after a reload");
  await page.locator(".kale").first().getByRole("switch", { name: "Autofarm" }).uncheck();

  step("The agent turns on the cloud tractor (farming with the phone locked)");
  await tab("Agent").click();
  const turns = await page.locator(".turn-agent").count();
  await page.getByLabel("Ask the agent").fill("Keep farming KALE even when my phone is locked");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.waitForFunction((count) => document.querySelectorAll(".turn-agent").length > count, turns, { timeout: LONG });
  await page.waitForFunction(() => !document.querySelector(".thinking"), undefined, { timeout: LONG });
  ok(`agent: ${(await page.locator(".turn-agent").last().innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
  await tab("Home").click();
  const cloudSwitch = page.locator(".kale").first().getByRole("switch", { name: "KaleFail Tractor" });
  await cloudSwitch.waitFor({ timeout: 30_000 });
  if (await cloudSwitch.isChecked()) ok("the cloud tractor switch is on");
  else bad("the cloud tractor switch is off");

  step("One tractor run on the server (the schedule does this every 15 minutes)");
  if (/localhost|127\.0\.0\.1/.test(ORIGIN)) {
    const run = (await (await fetch(`${ORIGIN}/api/mainnet/tractor/run?seconds=60`, { method: "POST" })).json()) as {
      results: { account: string; note: string }[];
    };
    ok(`run: ${run.results.map((result) => result.note).join(" | ").slice(0, 300)}`);
  } else {
    // The hosted build: start the real Vercel schedule once. A run takes up to about 5 minutes.
    execFileSync("npx", ["--yes", "vercel@66.6.0", "schedules", "invoke", "kale-tractor"], {
      cwd: resolve(import.meta.dirname, ".."),
      stdio: "ignore",
    });
    ok("invoked the production schedule");
  }
  const lastRun = page.locator(".kale").first().locator(".switch-row", { hasText: "Last run" });
  for (let i = 0; i < 40 && !(await lastRun.count()); i++) {
    await page.waitForTimeout(15_000);
    await page.reload();
    await page.locator(".kale").first().waitFor({ timeout: 60_000 });
  }
  await lastRun.waitFor({ timeout: 30_000 });
  ok((await page.locator(".kale").first().locator(".switch-row", { hasText: "KaleFail Tractor" }).innerText()).replace(/\s+/g, " "));
  await shot("kale-cloud");

  step("The agent reports how farming goes");
  await tab("Agent").click();
  const before = await page.locator(".turn-agent").count();
  await page.getByLabel("Ask the agent").fill("How is my KALE farming going?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.waitForFunction((count) => document.querySelectorAll(".turn-agent").length > count, before, { timeout: LONG });
  await page.waitForFunction(() => !document.querySelector(".thinking"), undefined, { timeout: LONG });
  const report = (await page.locator(".turn-agent").last().innerText()).replace(/\s+/g, " ");
  if (/cloud tractor|tractor/i.test(report)) ok(`agent: ${report.slice(0, 220)}`);
  else bad(`the report does not mention the cloud tractor: ${report.slice(0, 220)}`);

  step("The agent stops all farming (so this test wallet does not keep farming)");
  const turnsBefore = await page.locator(".turn-agent").count();
  await page.getByLabel("Ask the agent").fill("Tüm KALE farming'i durdur");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.waitForFunction((count) => document.querySelectorAll(".turn-agent").length > count, turnsBefore, { timeout: LONG });
  await page.waitForFunction(() => !document.querySelector(".thinking"), undefined, { timeout: LONG });
  ok(`agent: ${(await page.locator(".turn-agent").last().innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
  await tab("Home").click();
  const offSwitch = page.locator(".kale").first().getByRole("switch", { name: "KaleFail Tractor" });
  await offSwitch.waitFor({ timeout: 30_000 });
  if (!(await offSwitch.isChecked())) ok("the cloud tractor is off");
  else bad("the cloud tractor is still on");
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
  await shot("kale-failure");
} finally {
  await browser.close();
}

console.log(failures === 0 ? "\nKALE APP CHECK PASSED" : `\nKALE APP CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

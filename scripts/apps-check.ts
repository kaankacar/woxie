// Tries every sample app through the agent, in headless Chrome on the dev server:
// install it, ask the agent to use it, confirm, and check that the agent reports the outcome.
// A throwaway key plays the user's wallet. Needs `pnpm dev` running.
import { Chain, NETWORK, address, i128 } from "@agent-wallet/core";
import { BASE_FEE, Keypair, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { chromium } from "playwright-core";

const ORIGIN = process.env.APP_URL ?? "http://localhost:5173";
const SHOTS = process.env.SHOTS_DIR;
const LONG = 150_000;
// OWNER=passkey uses the developer passkey path, which also works on a hosted build.
const PASSKEY = process.env.OWNER === "passkey";
// ONLY=savings-jar runs one app, to look at one flow closely.
const ONLY = process.env.ONLY;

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
if (process.env.TRACE) {
  page.on("request", (request) => {
    if (request.url().includes("/api/")) console.log(`  [req] ${request.method()} ${new URL(request.url()).pathname}`);
  });
  page.on("response", async (response) => {
    if (response.url().includes("/agent")) console.log(`  [agent ${response.status()}] ${(await response.text().catch(() => "")).slice(0, 260)}`);
  });
}
if (PASSKEY) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

async function fund(wallet: string, xlm: bigint): Promise<void> {
  const server = new rpc.Server(NETWORK.rpcUrl);
  const funder = Keypair.random();
  await fetch(`${NETWORK.friendbotUrl}?addr=${funder.publicKey()}`);
  const draft = new TransactionBuilder(await server.getAccount(funder.publicKey()), { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase })
    .addOperation(
      Operation.invokeHostFunction({
        func: Chain.invokeFunc(NETWORK.nativeToken, "transfer", [address(funder.publicKey()), address(wallet), i128(xlm * 10_000_000n)]),
        auth: [],
      }),
    )
    .setTimeout(60)
    .build();
  const prepared = await server.prepareTransaction(draft);
  prepared.sign(funder);
  const sent = await server.sendTransaction(prepared);
  await server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 });
}

/** A link in the bottom tab bar. */
const tab = (name: string) => page.locator(".tabbar").getByRole("link", { name, exact: true });

async function install(name: string): Promise<void> {
  await tab("Apps").click();
  await page.locator(".app", { hasText: name }).getByRole("button", { name: "Install" }).click();
  await page.getByRole("dialog").waitFor({ timeout: 40_000 });
  await page.getByRole("button", { name: "Approve" }).click();
  await page.locator(".app", { hasText: name }).getByRole("button", { name: "Remove" }).waitFor({ timeout: LONG });
  await tab("Agent").click();
}

const agentTurns = () => page.locator(".turn-agent");

const idle = () => page.waitForFunction(() => !document.querySelector(".thinking"), undefined, { timeout: LONG });

/** Asks the agent for an action. It runs on its own. Returns what the agent says when it is done. */
async function act(request: string, planText: string): Promise<string> {
  const plans = await page.locator(".plan").count();
  await page.getByLabel("Ask the agent").fill(request);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const plan = page.locator(".plan").nth(plans);
  await plan.waitFor({ timeout: LONG });
  const text = await plan.innerText();
  if (text.includes(planText)) ok(`action: ${planText}`);
  else bad(`the action should say "${planText}", got: ${text.replace(/\n+/g, " | ")}`);
  await plan.getByText("Sent.").waitFor({ timeout: LONG });
  await idle();
  return (await agentTurns().last().innerText()).replace(/\s+/g, " ");
}

/** Asks the agent a question it must answer by reading the contract. */
async function askRead(question: string): Promise<string> {
  const before = await agentTurns().count();
  await page.getByLabel("Ask the agent").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.waitForFunction((count) => document.querySelectorAll(".turn-agent").length > count, before, { timeout: LONG });
  await idle();
  return (await agentTurns().last().innerText()).replace(/\s+/g, " ");
}

try {
  step("Log in with a wallet and fund the account");
  await page.goto(PASSKEY ? `${ORIGIN}/?owner=passkey` : `${ORIGIN}/?wallet=test`);
  await page.getByRole("button", { name: PASSKEY ? "Create wallet" : "Continue with Varial or LOBSTR" }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Get test XLM" }).waitFor({ timeout: LONG });
  await page.getByRole("link", { name: "Receive" }).click();
  const wallet = (await page.getByTestId("address").innerText()).trim();
  await fund(wallet, 100n);
  await page.getByRole("link", { name: "← Back" }).click();
  await page.locator(".balance-amount", { hasText: /^100$/ }).waitFor({ timeout: 60_000 });
  ok(`wallet ${wallet} holds 100 XLM`);

  step("Apps list: Friendbot first, then the sample apps");
  await tab("Apps").click();
  await page.locator(".app-name", { hasText: "Savings Jar" }).waitFor({ timeout: 30_000 });
  const names = await page.locator(".app-name").allInnerTexts();
  const flat = names.map((name) => name.replace(/\s+/g, " ").trim());
  if (/^Friendbot/i.test(flat[0] ?? "")) ok("Friendbot is at the top");
  else bad(`first entry is "${flat[0]}"`);
  for (const expected of ["Savings Jar", "Ye Olde Guestbook", "Daily Streak"]) {
    if (flat.some((name) => name.includes(expected))) ok(`listed: ${expected}`);
    else bad(`missing: ${expected}`);
  }
  for (const removed of ["Tip Jar", "Coin Flip", "Lucky Dice"]) {
    if (flat.some((name) => name.includes(removed))) bad(`still listed: ${removed}`);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/apps-list.png`, fullPage: true });

  if (!ONLY || ONLY === "savings-jar") {
  step("Savings Jar: save, then ask how much is saved (a read)");
  await install("Savings Jar");
  const saved = await act("Put 3 XLM into my savings jar", "Pay 3 XLM to Savings Jar");
  ok(`agent: ${saved.slice(0, 140)}`);
  const balance = await askRead("How much have I saved in the savings jar?");
  if (/\b3(\.0+)?\s*XLM/i.test(balance)) ok(`read answer: ${balance.slice(0, 140)}`);
  else bad(`the read answer has no "3 XLM": ${balance.slice(0, 200)}`);

  }

  if (!ONLY || ONLY === "guestbook") {
  step("Ye Olde Guestbook (the docs tutorial contract): write a message for free, then read the newest one");
  await install("Ye Olde Guestbook");
  const text = `gm from Woxie ${Date.now() % 100000}`;
  const signed = await act(`Sign the guestbook with the title "gm" and the message "${text}"`, "Use Ye Olde Guestbook: write_message");
  ok(`agent: ${signed.slice(0, 140)}`);
  const latest = await askRead("What is the newest message in the guestbook? Quote it.");
  if (latest.includes(text)) ok(`read answer: ${latest.slice(0, 140)}`);
  else bad(`the newest message was not read back: ${latest.slice(0, 200)}`);

  }

  if (!ONLY || ONLY === "daily-streak") {
  step("Daily Streak: a free action");
  await install("Daily Streak");
  const streak = await act("Check me in for today", "Use Daily Streak: check_in");
  if (/\b1\b|one|first/i.test(streak)) ok(`agent: ${streak.slice(0, 140)}`);
  else bad(`no streak count in: ${streak.slice(0, 200)}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/apps-thread.png` });
  }
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/apps-failure.png` });
} finally {
  await browser.close();
}

console.log(failures === 0 ? "\nAPPS CHECK PASSED" : `\nAPPS CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

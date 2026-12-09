// Drives the real wallet app in headless Chrome with a virtual passkey, on testnet:
// create wallet, fund it, install the savings jar, ask the agent to save, see the limit block the next deposit, uninstall.
// Needs `pnpm dev` running. Screenshots go to SHOTS_DIR when it is set.
import { Chain, NETWORK, address, deployment, i128, isDeployed } from "@agent-wallet/core";
import { BASE_FEE, Keypair, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { type Page, chromium } from "playwright-core";

const ORIGIN = process.env.APP_URL ?? "http://localhost:5173";
const SHOTS = process.env.SHOTS_DIR;
// The login is the user's own wallet. Here a throwaway key plays Varial, which only the dev server allows.
// OWNER=passkey runs the developer passkey path instead. Use it against a hosted build.
const WALLET_MODE = process.env.OWNER !== "passkey";
const LONG = 120_000;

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

const cdp = await context.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: {
    protocol: "ctap2",
    transport: "internal",
    hasResidentKey: true,
    hasUserVerification: true,
    isUserVerified: true,
    automaticPresenceSimulation: true,
  },
});

async function shot(name: string, target: Page = page): Promise<void> {
  if (SHOTS) await target.screenshot({ path: `${SHOTS}/${name}.png` });
}

/** Stands in for the user's existing wallet: one token transfer from a G account to the C address. */
async function fundFromClassicWallet(wallet: string, xlm: bigint): Promise<void> {
  const server = new rpc.Server(NETWORK.rpcUrl);
  const funder = Keypair.random();
  await fetch(`${NETWORK.friendbotUrl}?addr=${funder.publicKey()}`);
  const draft = new TransactionBuilder(await server.getAccount(funder.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: NETWORK.passphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: Chain.invokeFunc(NETWORK.nativeToken, "transfer", [
          address(funder.publicKey()),
          address(wallet),
          i128(xlm * 10_000_000n),
        ]),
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

/** The card of one app, found by its name (a description can mention another app). */
const card = (name: string) => page.locator(".app").filter({ has: page.locator(".app-name", { hasText: name }) });

async function ask(text: string): Promise<void> {
  await tab("Agent").click();
  await page.getByLabel("Ask the agent").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

try {
  step(WALLET_MODE ? "Onboarding: log in with a wallet (its G account becomes the owner)" : "Onboarding: create a wallet with a passkey");
  const started = Date.now();
  await page.goto(WALLET_MODE ? `${ORIGIN}/?wallet=test` : `${ORIGIN}/?owner=passkey`);
  const entry = page.getByRole("button", { name: WALLET_MODE ? "Continue with Varial or LOBSTR" : "Create wallet" });
  await entry.waitFor({ timeout: 20_000 });
  await page.waitForTimeout(3_200); // let the intro finish, for the screenshot
  await shot("01-onboarding");
  await entry.click();
  await page.locator(".balance-meta", { hasText: "XLM" }).waitFor({ timeout: LONG });
  ok(`wallet ready in ${((Date.now() - started - 3_200) / 1000).toFixed(1)} s (no seed phrase, no fee shown)`);
  await page.getByRole("button", { name: "Get test XLM" }).waitFor({ timeout: 20_000 });
  ok("the empty wallet offers Friendbot first");
  await shot("02-home-empty");

  step("Receive: the C address and the exchange warning");
  await page.getByRole("link", { name: "Receive" }).click();
  const wallet = (await page.getByTestId("address").innerText()).trim();
  if (/^C[A-Z2-7]{55}$/.test(wallet)) ok(`address ${wallet}`);
  else bad(`unexpected address "${wallet}"`);
  if (await page.getByText("Do not withdraw from an exchange").isVisible()) ok("exchange warning is shown");
  else bad("exchange warning is missing");
  if ((await page.content()).includes(">G") && /\bG[A-Z2-7]{55}\b/.test(await page.content())) bad("a G address is visible");
  await shot("03-receive");

  step("Fund the wallet from a classic account (stands in for Varial)");
  await fundFromClassicWallet(wallet, 100n);
  await page.getByRole("link", { name: "← Back" }).click();
  await page.locator(".balance-amount", { hasText: /^100$/ }).waitFor({ timeout: 40_000 });
  ok("balance shows 100 XLM");
  await shot("04-home-funded");

  if (!WALLET_MODE) {
    step("Add funds: the wallet picker offers Varial, LOBSTR, and a phone wallet");
    await page.getByRole("link", { name: "Receive" }).click();
    await page.getByRole("link", { name: "Add funds from your wallet app" }).click();
    await page.getByRole("button", { name: "Choose a wallet" }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByText("Wallet on your phone").waitFor({ timeout: 30_000 });
    const picker = await sheet.innerText();
    if (picker.includes("Varial") && picker.includes("LOBSTR")) ok("picker lists Varial, LOBSTR, and a phone wallet");
    else bad(`unexpected picker: ${picker.replace(/\n+/g, " | ").slice(0, 200)}`);
    if (/freighter/i.test(picker)) bad('the picker still says "Freighter"');
    await page.waitForTimeout(400);
    await shot("04b-wallet-picker");
    await page.keyboard.press("Escape");
    await page.goto(ORIGIN);
    await page.locator(".balance-amount", { hasText: /^100$/ }).waitFor({ timeout: 40_000 });
  }

  step("Apps: install the savings jar through the permission sheet");
  await tab("Apps").click();
  await card("Savings Jar").getByRole("button", { name: "Install" }).click();
  await page.getByRole("dialog").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  await shot("05-permission-sheet");
  const sheet = (await page.getByRole("dialog").innerText()).toLowerCase();
  for (const expected of ["It can pay this app up to 20 XLM per day", "It can't pay anyone else", "Ends"]) {
    if (sheet.includes(expected.toLowerCase())) ok(`sheet shows "${expected}"`);
    else bad(`sheet is missing "${expected}"`);
  }
  await page.getByRole("button", { name: "Approve" }).click();
  await page.getByText("20 of 20 XLM left per day").waitFor({ timeout: LONG });
  ok("installed: 20 of 20 XLM left per day");
  await shot("06-apps-installed");

  step("Agent: save 8 XLM, inside the limit. It runs with no confirmation");
  await ask("Put 8 XLM into my savings jar");
  const first = page.locator(".plan").first();
  await first.waitFor({ timeout: LONG });
  await shot("07-plan");
  const plan = await first.innerText();
  if (plan.includes("Pay 8 XLM to Savings Jar")) ok('the agent\'s action reads "Pay 8 XLM to Savings Jar"');
  else bad(`unexpected action: ${plan.replace(/\n/g, " | ")}`);
  await first.getByText("Sent.").waitFor({ timeout: LONG });
  ok("deposit sent with the session key (no confirmation, no owner prompt)");
  await page.waitForFunction(() => !document.querySelector(".thinking"), undefined, { timeout: LONG });
  await shot("08-save-done");
  await tab("Home").click();
  await page.locator(".balance-amount", { hasText: /^92$/ }).waitFor({ timeout: 40_000 });
  ok("balance shows 92 XLM");

  step("Agent: save 15 XLM more, over the limit");
  await ask("Now save 15 XLM more");
  const blockedPlan = page.locator(".plan").nth(1);
  await blockedPlan.waitFor({ timeout: LONG });
  const blocked = await blockedPlan.innerText();
  if (blocked.includes("Blocked by your wallet")) ok(`blocked: ${blocked.split("\n").find((l) => l.includes("Blocked"))}`);
  else bad(`the over-limit deposit was not blocked: ${blocked.replace(/\n/g, " | ")}`);
  await page.waitForFunction(() => !document.querySelector(".thinking"), undefined, { timeout: LONG });
  await page.waitForTimeout(600);
  await shot("09-blocked");

  step(WALLET_MODE ? "Owner: approve the blocked deposit in the wallet instead" : "Owner: approve the blocked deposit with the passkey instead");
  await blockedPlan.getByRole("button", { name: "Approve it myself" }).click();
  await blockedPlan.getByText("Sent.").waitFor({ timeout: LONG });
  await tab("Home").click();
  await page.locator(".balance-amount", { hasText: /^77$/ }).waitFor({ timeout: 40_000 });
  ok("the owner's approval went through: balance shows 77 XLM");
  await page.waitForFunction(() => !document.querySelector(".thinking"), undefined, { timeout: LONG });

  step("Publish: an open submission is listed as unverified");
  await tab("Apps").click();
  await page.getByText("12 of 20 XLM left per day").waitFor({ timeout: 40_000 });
  ok("the owner's payment did not use the app's allowance: 12 of 20 XLM left");
  await page.getByRole("link", { name: "Publish" }).click();
  await page.getByLabel("Name").fill("Second Jar");
  await page.getByLabel("What it does").fill("Another tip jar, published through the open form.");
  await page.getByLabel("Contract addresses").fill(deployment("testnet").otherTipJar ?? "");
  await page.getByLabel("skill.md URL").fill("https://example.com/second-jar/skill.md");
  await page.getByLabel("Limit (XLM)").fill("3");
  await shot("10-publish");
  await page.getByRole("button", { name: "Publish" }).click();
  // A second run finds the app already published. Both outcomes leave it in the list.
  await Promise.race([
    page.getByRole("heading", { name: "Apps", exact: true }).waitFor({ timeout: 30_000 }),
    page.getByText("already published").waitFor({ timeout: 30_000 }),
  ]);
  if (await page.getByText("already published").isVisible()) await page.getByRole("link", { name: "← Back" }).click();
  const second = page.locator(".app", { hasText: "Second Jar" });
  await second.waitFor({ timeout: 30_000 });
  if ((await second.innerText()).toLowerCase().includes("unverified")) ok("Second Jar is listed as unverified");
  else bad("Second Jar is not labelled unverified");
  await second.getByRole("button", { name: "Install" }).click();
  await page.getByRole("dialog").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  if ((await page.getByRole("dialog").innerText()).includes("Not verified")) ok("the permission sheet warns that it is not verified");
  else bad("the permission sheet has no unverified warning");
  await shot("11-unverified-sheet");
  await page.getByRole("button", { name: "Cancel" }).click();

  step("Apps: remove the savings jar");
  await card("Savings Jar").getByRole("button", { name: "Remove" }).click();
  await card("Savings Jar").getByRole("button", { name: "Install" }).waitFor({ timeout: LONG });
  ok("removed: the savings jar is back under Browse");
  await shot("12-apps-removed");

  step("Network follows the wallet");
  await tab("Home").click();
  if ((await page.locator(".net-pill").innerText()).includes("Testnet")) ok("the home screen names the wallet's network: Testnet");
  else bad("the home screen does not name the network");
  if (!isDeployed("mainnet")) {
    // A wallet on mainnet lands here until the contracts are deployed there.
    await page.goto(`${ORIGIN}/?network=mainnet`);
    await page.getByText("Your wallet is on Mainnet.").waitFor({ timeout: 30_000 });
    ok("a wallet on mainnet is told to switch to testnet");
    await shot("14-mainnet-unavailable");
  }
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
  await shot("99-failure");
} finally {
  await browser.close();
}

console.log(failures === 0 ? "\nAPP CHECK PASSED" : `\nAPP CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
